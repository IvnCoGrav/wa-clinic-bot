// Catatan kontrak error: catch kosong di modal ini adalah pengayaan detail
// reservasi (data lengkap setelah data ringkas tampil) dan riwayat browser.
// Detail ringkas sudah terlihat, jadi kegagalan tidak mengosongkan modal.
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { apiRequest } from '../../services/api';
import { useUiFeedback } from '../common/UiFeedback';
import { useAuth } from '../../contexts/AuthContext';
import { Modal } from '../ui/Modal';
import { calculateHaversineKm, getGoogleMapsDirectionUrl, getLocationBadgeConfig } from '../../utils/geoUtils';
import {
  X,
  Info,
  User,
  MapPin,
  Baby,
  Calendar as CalendarIcon,
  FileText,
  AlertTriangle,
  Check,
  CheckCircle,
  CheckCheck,
  Navigation,
  Camera,
  PenLine,
  Upload,
  Trash2,
  Maximize2,
  Eye,
  Receipt,
  Loader,
  Copy,
  MessageSquare,
  Plus,
} from 'lucide-react';
import { evaluatePaymentProof, isRenderableImageProof } from '../../utils/paymentProof';
import { extractBabiesFromRawText } from '../../utils/reservationBabies';
import { resolveReservationAddress } from '../../utils/reservationAddress';
import { resolveChildAgeRows, momGestationalBadge } from '../../utils/clinicalAge';
import { generateReservationInvoiceText } from '../../utils/paymentInvoiceFormatter';
import { buildLoyaltyTrackingUrl } from '../../utils/loyaltyUrl';
import { Reservation } from '../../types';
import { CreateReservationModal } from '../calendar/CreateReservationModal';
import { AddressBookDrawer } from '../customer/AddressBookDrawer';
import { extractDurationMinutes } from '../../utils/durationCalculator';
import { getCleanTreatmentName, getTotalDurationLabel } from '../../utils/treatmentFormatter';
import { formatWib, formatWibClock } from '../../utils/dateWib';
import { getReservationPaymentState, isPaymentVerified } from '../../utils/reservationPayment';

interface StaffOption {
  id: string;
  name: string;
  role?: string;
  active?: boolean;
}

interface ReservationDetailModalProps {
  reservation: Reservation | null;
  staffList: StaffOption[];
  user?: { id: string } | null;
  googleCalendarMockActive: boolean;
  onClose: () => void;
  onUpdate: () => void; // Refresh parent list
  // Callback functions that will be implemented by parent
  onConfirm?: (id: string) => Promise<void>;
  onComplete?: (id: string) => Promise<void>;
  onStatusChange?: (id: string, newStatus: string) => Promise<void>;
  onSetDate?: (id: string, date: string) => Promise<void>;
  onAssignStaff?: (id: string, staffId: string | null) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onCancel?: (id: string) => Promise<void>;
  onDeletePermanent?: (id: string) => Promise<void>;
  onOpenChatHistory?: (customerId: string, customerName?: string, customerPhone?: string) => void;
  onProofUpload?: (file: File) => Promise<void>;
  onProofRemove?: () => Promise<void>;
  onOpenEditLocation?: (res: Reservation) => void;
  onProofView?: (res: Reservation) => void;
  onHousePhotoView?: (url: string) => void;
}

const getBabyRows = (res: Reservation): Array<{ name: string; age: string; regAge?: string }> => {
  return resolveChildAgeRows(res as any, extractBabiesFromRawText);
};

const getPaymentMethodLabel = (m?: string | null) => {
  if (m === 'CASH') return 'Tunai';
  if (m === 'TRANSFER') return 'Transfer';
  if (m === 'QRIS') return 'QRIS';
  return '-';
};

/**
 * Ekstrak alamat jalan lengkap dari raw_text form reservasi ("Alamat & Shareloc : ...").
 * Mengembalikan null bila tidak ada (biarkan UI fallback ke kelurahan/kecamatan).
 */
const getDetailedAddress = (res: Reservation): string | null => {
  if (!res) return null;
  return resolveReservationAddress(res as any).street || null;
};

const formatBookingDate = (dateStr: string | null | undefined, detail?: string | null) => {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    const dayMonth = formatWib(d, { day: 'numeric', month: 'short' });
    const startTime = formatWibClock(d).replace('.', ':');
    const duration = extractDurationMinutes(detail);
    const endD = new Date(d.getTime() + duration * 60 * 1000);
    const endTime = formatWibClock(endD).replace('.', ':');
    return `${dayMonth} ${startTime} - ${endTime}`;
  } catch {
    return '';
  }
};



export const ReservationDetailModal: React.FC<ReservationDetailModalProps> = ({
  reservation,
  staffList,
  user,
  googleCalendarMockActive,
  onClose,
  onUpdate,
  onConfirm,
  onComplete,
  onStatusChange,
  onSetDate,
  onAssignStaff,
  onDelete,
  onCancel,
  onDeletePermanent,
  onOpenChatHistory,
  onProofUpload,
  onProofRemove,
  onOpenEditLocation,
  onProofView,
  onHousePhotoView,
}) => {
  if (!reservation) return null;

  const [activeRes, setActiveRes] = useState<any>(reservation);
  useEffect(() => {
    setActiveRes(reservation);
    const cust = (reservation as any)?.customer;
    // Kelengkapan buku alamat = prasyarat pemilih alamat di form edit. Payload
    // ramping (LiveChat/list) sering punya phone + distance_km tapi tanpa
    // preferences.saved_addresses → dulu fetch detail dilewati dan admin tidak
    // bisa memilih alamat. Hidrasi detail bila salah satu bagian hilang.
    const hasAddressBook = Array.isArray(cust?.preferences?.saved_addresses) && cust.preferences.saved_addresses.length > 0;
    // ID kartu selalu ada di payload list, tetapi OBJEK kartu hanya dikirim oleh
    // GET detail. Bila ID ada tanpa objek, fetch tetap wajib — kalau tidak,
    // detail jatuh ke profil induk (kasus alamat kedua Bunda Briella 2026-11-06).
    const hasLinkedCard = Boolean((reservation as any)?.customer_address)
      || !Boolean((reservation as any)?.customer_address_id);
    const hasFullCustomer = Boolean(cust?.phone && cust?.distance_km != null && hasAddressBook && hasLinkedCard);
    if ((reservation as any)?.id && !hasFullCustomer) {
      apiRequest(`/api/admin/reservation/${(reservation as any).id}`)
        .then((res: any) => {
          const full = res?.reservation || res?.data || res;
          if (full) setActiveRes(full);
        })
        .catch(() => {});
    }
  }, [reservation]);

  // Gunakan hydrasi penuh jika tersedia
  const displayReservation: any = activeRes || reservation;
  const addressBookCustomerId = displayReservation?.customer?.id || displayReservation?.customer_id || null;

  // Setelah kartu alamat diubah/dipilih, tarik ulang detail kanonik (kartu +
  // ongkir + relasi) agar tampilan tidak memakai snapshot lama.
  const refreshCanonicalDetail = () => {
    const rid = displayReservation?.id;
    if (rid) {
      apiRequest(`/api/admin/reservation/${rid}`)
        .then((res: any) => {
          const full = res?.reservation || res?.data || res;
          if (full) setActiveRes(full);
        })
        .catch(() => {});
    }
    onUpdate?.();
  };

  // Proyeksi alamat efektif: kartu tertaut → raw_text → preferences → profil.
  // Satu seam agar jalan, wilayah, jarak, ongkir, dan titik peta tidak divergen.
  const resolvedAddress = useMemo(
    () => resolveReservationAddress(displayReservation),
    [displayReservation]
  );

  // Jarak WAJIB ikut kartu: rumah kedua bisa jauh lebih dekat daripada profil
  // induk (19.8 km vs 5.2 km pada kasus Bunda Briella).
  const resolvedDistanceKm = useMemo(() => {
    if (typeof resolvedAddress.distanceKm === 'number' && resolvedAddress.distanceKm > 0) {
      return resolvedAddress.distanceKm;
    }
    if (resolvedAddress.lat != null && resolvedAddress.lng != null) {
      // Koordinat klinik default (Sidoarjo) - akan di-override oleh fetch map-points jika perlu
      const clinicLat = -7.34886;
      const clinicLng = 112.751677;
      return calculateHaversineKm(clinicLat, clinicLng, resolvedAddress.lat, resolvedAddress.lng);
    }
    return null;
  }, [resolvedAddress]);

  const { toast, confirm } = useUiFeedback();
  const [editDate, setEditDate] = useState('');
  const [assigningStaff, setAssigningStaff] = useState(false);
  const [proofUploading, setProofUploading] = useState(false);
  const [verifyingPayment, setVerifyingPayment] = useState(false);
  const [unmarkingLegacy, setUnmarkingLegacy] = useState(false);
  const [showUnmarkReason, setShowUnmarkReason] = useState(false);
  const [unmarkReason, setUnmarkReason] = useState('Data lama tercatat lunas tanpa bukti verifikasi kasir');
  const [submittingLocation, setSubmittingLocation] = useState(false);
  const proofFileInputRef = useRef<HTMLInputElement>(null);

  // Full Edit Mode State (delegates to unified CreateReservationModal in edit mode)
  const [isEditing, setIsEditing] = useState(false);
  // Buku alamat kartu (edit/pilih alamat) — dipakai tombol pensil di blok lokasi.
  const [addressBookOpen, setAddressBookOpen] = useState(false);

  useEffect(() => {
    if (displayReservation?.booking_date) {
      const d = new Date(displayReservation.booking_date);
      const tzOffset = d.getTimezoneOffset() * 60000;
      const localIso = new Date(d.getTime() - tzOffset).toISOString().slice(0, 16);
      setEditDate(localIso);
    } else {
      setEditDate('');
    }
  }, [reservation]);

  const handleProofPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('Hanya file gambar yang didukung.', 'error');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast('Gambar maksimal 8 MB.', 'error');
      return;
    }
    onProofUpload?.(file);
    if (proofFileInputRef.current) proofFileInputRef.current.value = '';
  };

  const handleProofRemoveClick = async () => {
    const ok = await confirm({
      title: 'Hapus Bukti Bayar',
      message: 'Hapus bukti bayar dari reservasi ini?',
      danger: true,
      confirmText: 'Ya, Hapus',
    });
    if (!ok) return;
    await onProofRemove?.();
    toast('Bukti bayar dihapus.', 'success');
    onUpdate();
  };

  const handleVerifyPaymentClick = async (methodOverride?: 'CASH' | 'TRANSFER' | 'QRIS') => {
    const paymentMethod = methodOverride || (displayReservation.payment_method as any) || 'TRANSFER';
    if (!displayReservation.proof_url && paymentMethod !== 'CASH') {
      toast('Belum ada bukti transfer untuk diverifikasi. Untuk tanpa bukti, gunakan verifikasi tunai.', 'error');
      return;
    }
    const isCash = paymentMethod === 'CASH';
    const ok = await confirm({
      title: isCash ? 'Verifikasi Pembayaran Tunai' : 'Verifikasi Pembayaran Transfer',
      message: isCash
        ? 'Tandai reservasi ini sebagai LUNAS (tunai) tanpa bukti transfer? Pastikan uang sudah diterima.'
        : 'Tandai reservasi ini sebagai LUNAS berdasarkan bukti transfer yang telah diunggah?',
      confirmText: 'Ya, Verifikasi Lunas',
    });
    if (!ok) return;

    setVerifyingPayment(true);
    try {
      const res = await apiRequest(`/api/admin/reservation/${displayReservation.id}/verify-payment`, {
        method: 'POST',
        body: JSON.stringify({ paymentMethod }),
      });
      if (res?.success) {
        toast(isCash ? 'Pembayaran tunai berhasil diverifikasi lunas!' : 'Pembayaran transfer berhasil diverifikasi lunas!', 'success');
        if (res.data?.status) {
          setActiveRes((prev: any) => ({
            ...prev,
            status: res.data.status,
            payment_verified_at: res.data.paymentVerifiedAt || new Date().toISOString(),
            purchase_occurred_at: res.data.purchaseOccurredAt || prev?.purchase_occurred_at,
            purchase_value: res.data.purchaseValue ?? prev?.purchase_value,
            payment_method: res.data.paymentMethod || prev?.payment_method || paymentMethod,
          }));
        }
        onUpdate();
      } else {
        toast(`Gagal memverifikasi: ${res?.error || 'Terjadi kesalahan'}`, 'error');
      }
    } catch (err: any) {
      toast(`Gagal memverifikasi: ${err.message}`, 'error');
    } finally {
      setVerifyingPayment(false);
    }
  };

  const handleUnmarkLegacyPaymentClick = async () => {
    const reason = unmarkReason.trim();
    if (reason.length < 5) {
      toast('Alasan minimal 5 karakter.', 'error');
      return;
    }
    const ok = await confirm({
      title: 'Tandai Belum Bayar (Data Lama)',
      message: `Status lunas data lama akan dilepas karena tidak ada bukti verifikasi kasir.\n\nAlasan: ${reason}`,
      danger: true,
      confirmText: 'Ya, Tandai Belum Bayar',
    });
    if (!ok) return;
    setUnmarkingLegacy(true);
    try {
      const res = await apiRequest(`/api/admin/reservation/${displayReservation.id}/unmark-legacy-payment`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      if (res?.success) {
        toast('Data lama ditandai belum bayar.', 'success');
        setShowUnmarkReason(false);
        setActiveRes((prev: any) => ({
          ...prev,
          purchase_occurred_at: null,
          payment_verified_at: null,
        }));
        onUpdate();
      } else {
        toast(`Gagal: ${res?.error || 'Terjadi kesalahan'}`, 'error');
      }
    } catch (err: any) {
      toast(`Gagal: ${err.message}`, 'error');
    } finally {
      setUnmarkingLegacy(false);
    }
  };

  const handleSetDateClick = async () => {
    if (!editDate || !onSetDate) return;
    try {
      const parsed = new Date(editDate);
      if (isNaN(parsed.getTime())) {
        toast('Format tanggal tidak valid', 'error');
        return;
      }
      await onSetDate(displayReservation.id, parsed.toISOString());
      toast('Jadwal reservasi berhasil diperbarui.', 'success');
      onUpdate();
    } catch (err: any) {
      toast(`Gagal memperbarui jadwal: ${err.message}`, 'error');
    }
  };
  const handleSaveEditDate = handleSetDateClick;

  const handleStaffChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const staffId = e.target.value || null;
    setAssigningStaff(true);
    try {
      await onAssignStaff?.(displayReservation.id, staffId);
      // Optimistik lokal: dropdown & label "Ditugaskan ke" langsung reaktif tanpa
      // menunggu refetch parent (yang bisa lambat / gagal senyap).
      const assignedObj = staffId ? staffList.find((s) => s.id === staffId) : null;
      setActiveRes((prev: any) => ({
        ...prev,
        assigned_staff_id: staffId,
        assigned_staff: assignedObj ? { id: assignedObj.id, name: assignedObj.name } : null,
      }));
      toast(staffId ? 'Staff berhasil ditugaskan ke reservasi.' : 'Penugasan staff telah dilepas.', 'success');
      onUpdate();
    } catch (err: any) {
      toast(`Gagal menugaskan staff: ${err.message}`, 'error');
    } finally {
      setAssigningStaff(false);
    }
  };
  const handleAssignStaffClick = (staffId: string | null) =>
    handleStaffChange({ target: { value: staffId || '' } } as any);

  const handleConfirmClick = async () => {
    if (!onConfirm) return;
    await onConfirm(displayReservation.id);
    toast('Reservasi terkonfirmasi & terjadwal: disinkronkan ke Google Calendar', 'success');
    onUpdate();
  };

  const handleCompleteClick = async () => {
    if (!onComplete) return;
    await onComplete(displayReservation.id);
    toast('Reservasi berhasil ditandai Selesai Treatment!', 'success');
    onUpdate();
  };

  const handleStatusChangeClick = async (newStatus: string) => {
    if (!onStatusChange) return;
    await onStatusChange(displayReservation.id, newStatus);
    toast(`Status reservasi diubah menjadi ${newStatus}.`, 'success');
    onUpdate();
  };

  const handleCancelClick = async () => {
    if (onCancel) {
      await onCancel(displayReservation.id);
      return;
    }
    const ok = await confirm({
      title: 'Batalkan Reservasi?',
      message: 'Apakah Anda yakin ingin membatalkan jadwal reservasi ini? Status reservasi akan diubah menjadi Cancelled.',
      confirmText: 'Ya, Batalkan',
      danger: true,
    });
    if (!ok) return;
    if (onStatusChange) {
      await onStatusChange(displayReservation.id, 'cancelled');
    } else if (onDelete) {
      await onDelete(displayReservation.id);
    }
    toast('Reservasi berhasil dibatalkan.', 'success');
    onClose();
    onUpdate();
  };

  const handleDeletePermanentClick = async () => {
    if (onDeletePermanent) {
      await onDeletePermanent(displayReservation.id);
      return;
    }
    const ok = await confirm({
      title: 'Arsipkan Reservasi?',
      message: 'Apakah Anda yakin ingin memindahkan reservasi ini ke arsip? Data disimpan selama 60 hari dan dapat dipulihkan kapan saja.',
      confirmText: 'Ya, Arsipkan',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiRequest(`/api/admin/reservation/${displayReservation.id}`, {
        method: 'DELETE',
      });
      toast('Reservasi diarsipkan (disimpan 60 hari).', 'success');
      onClose();
      onUpdate();
    } catch (err: any) {
      toast(`Gagal menghapus reservasi: ${err.message}`, 'error');
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'confirmed':
        return <span className="px-2.5 py-0.5 rounded-full bg-success-soft border border-success-line text-success text-xs font-semibold">Confirmed</span>;
      case 'completed':
        return <span className="px-2.5 py-0.5 rounded-full bg-info-soft border border-info-line text-info text-xs font-semibold">Completed</span>;
      case 'cancelled':
        return <span className="px-2.5 py-0.5 rounded-full bg-danger-soft border border-danger-line text-danger text-xs font-semibold">Cancelled</span>;
      default:
        return <span className="px-2.5 py-0.5 rounded-full bg-warning-soft border border-warning-line text-warning text-xs font-semibold">Pending</span>;
    }
  };

  const [copiedInvoice, setCopiedInvoice] = useState(false);

  const handleCopyInvoice = async () => {
    try {
      const loyaltyUrl = buildLoyaltyTrackingUrl((displayReservation.customer as any)?.phone);
      const text = generateReservationInvoiceText({
        reservation,
        customer: displayReservation.customer as any,
        loyaltyTrackingUrl: loyaltyUrl,
      });
      await navigator.clipboard.writeText(text);
      setCopiedInvoice(true);
      toast('Format invoice WhatsApp berhasil disalin ke clipboard!', 'success');
      setTimeout(() => setCopiedInvoice(false), 3000);
    } catch {
      toast('Gagal menyalin invoice ke clipboard.', 'error');
    }
  };

  // Keyboard Escape, app-swipe-back & popstate listeners for mobile back gestures
  useEffect(() => {
    try {
      window.history.pushState({ modal: 'reservation-detail' }, '');
    } catch (_) {}

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    const handleSwipeBack = (e: Event) => {
      e.preventDefault();
      onClose();
    };

    const handlePopState = () => {
      onClose();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('app-swipe-back', handleSwipeBack);
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('app-swipe-back', handleSwipeBack);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [onClose]);

  if (isEditing) {
    return (
      <CreateReservationModal
        isOpen={true}
        mode="edit"
        initialReservation={displayReservation}
        initialAddress={getDetailedAddress(displayReservation)}
        initialLandmark={
          ((displayReservation as any)?.customer?.preferences?.landmark
            || (displayReservation as any)?.customer?.preferences?.address_notes
            || (displayReservation as any)?.customer?.address_notes
            || null) as string | null
        }
        staffList={staffList}
        onClose={() => setIsEditing(false)}
        onSuccess={(updatedRes) => {
          setIsEditing(false);
          if (updatedRes) setActiveRes(updatedRes);
          onUpdate();
          onClose();
        }}
      />
    );
  }

  return (
    <>
      <Modal
        open
        onClose={onClose}
        size="lg"
        variant="sheet"
        bodyClassName="p-4 sm:p-6 overflow-y-auto overscroll-contain touch-scroll-y flex-1"
        title={
          <span className="flex items-center gap-2">
            <Info size={18} className="text-accent shrink-0" aria-hidden="true" />
            <span>Detail Reservasi</span>
          </span>
        }
        subtitle="Kelola penugasan terapis, tanggal jadwal, dan status pembayaran"
        headerAction={
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="px-3 py-1.5 rounded-xl bg-surface hover:bg-emerald-50 dark:hover:bg-fill-2 text-accent border border-emerald-300 dark:border-emerald-700 text-xs font-bold transition flex items-center space-x-1.5 shadow-2xs cursor-pointer"
            title="Buka Form Ubah Jadwal/Data Reservasi"
          >
            <PenLine size={13} aria-hidden="true" />
            <span>Edit</span>
          </button>
        }
      >

        {/* Series Banner (Paket Berseri) */}
        {Boolean(displayReservation.series_id || (displayReservation as any).session_number) && (
          <div className="p-3 bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-xl flex items-center justify-between shadow-2xs">
            <div className="flex items-center space-x-2">
              <span className="px-2 py-0.5 text-[10px] font-bold uppercase rounded bg-accent text-on-solid tracking-wider">
                Paket Berseri
              </span>
              <span className="text-xs font-bold text-blue-900 dark:text-blue-200">
                Sesi {(displayReservation as any).session_number ?? '?'} dari {(displayReservation as any).total_sessions ?? '?'}
              </span>
            </div>
            {displayReservation.series_id && (
              <span className="text-[10px] text-blue-700 dark:text-blue-300 font-mono">
                ID: {displayReservation.series_id.slice(0, 8)}...
              </span>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* STANDARD DETAIL VIEW */}
        {/* ========================================================= */}
        <div className="space-y-4 sm:space-y-5">
          {/* Info contents split layout */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5 text-xs">
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-surface-2 border border-divider space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-ink-3 font-bold block uppercase">Data Pasien</span>
                    {getStatusBadge(displayReservation.status)}
                  </div>
                  <div className="flex items-center space-x-2 text-ink">
                    <User size={15} className="text-ink-3 flex-shrink-0" />
                    <span className="font-semibold break-all">
                      {displayReservation.customer?.name || 'Bunda'} ({displayReservation.customer?.phone})
                    </span>
                  </div>
                  {resolvedAddress.regionLabel && (
                    <div className="flex items-center space-x-2 text-ink-2 text-[11px]">
                      <MapPin size={13} className="text-ink-3 flex-shrink-0" />
                      <span className="break-words">
                        {resolvedAddress.regionLabel}
                      </span>
                    </div>
                  )}
                  {resolvedAddress.street && resolvedAddress.street !== resolvedAddress.regionLabel && (
                    <div className="flex items-start space-x-2 text-ink text-[11px]">
                      <MapPin size={13} className="text-accent flex-shrink-0 mt-0.5" />
                      <span className="break-words font-medium">{resolvedAddress.street}</span>
                    </div>
                  )}

                  {/* Info Moms (kehamilan / nifas) — badge dinamis, bukan teks mentah */}
                  {momGestationalBadge((displayReservation as any).mom_gestational_info) && (
                    <div className="mt-2 pt-2 border-t border-divider">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-pink-50 dark:bg-pink-950/40 text-pink-800 dark:text-rose-400 border border-pink-200 dark:border-pink-800/40 text-[11px] font-bold">
                        {momGestationalBadge((displayReservation as any).mom_gestational_info)}
                      </span>
                    </div>
                  )}

                  {/* Baby / Anak info */}
                  {getBabyRows(displayReservation).length > 0 && (
                    <div className="mt-2 pt-2 border-t border-divider space-y-1.5">
                      <span className="text-[11px] text-accent font-bold uppercase tracking-wider block">
                        Bayi / Anak ({getBabyRows(displayReservation).length})
                      </span>
                      {getBabyRows(displayReservation).map((baby, i) => (
                        <div key={i} className="flex items-center space-x-2 text-ink">
                          <Baby size={14} className="text-accent flex-shrink-0" />
                          <span className="break-words">
                            <span className="font-semibold">{baby.name || '-'}</span>
                            <span className="text-ink-2 text-xs"> · {baby.age || '?'}</span>
                            {baby.regAge && baby.regAge !== baby.age && (
                              <span className="text-ink-3 text-[11px] ml-1">
                                (saat booking: {baby.regAge})
                              </span>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-surface-2 border border-divider space-y-2.5">
                  <span className="text-[11px] text-ink-3 font-bold block uppercase">Lokasi & Pengiriman</span>
                  <div className="flex justify-between text-xs">
                    <span className="text-ink-3">Jarak dari Cabang</span>
                    <span className="text-ink font-bold">
                      {resolvedDistanceKm !== null ? `${resolvedDistanceKm.toFixed(1)} km` : '-'}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-ink-3">Ongkir</span>
                    <span className="text-ink font-bold">
                      {resolvedAddress.ongkir != null
                        ? `Rp ${Number(resolvedAddress.ongkir).toLocaleString('id-ID')}`
                        : 'Gratis / Belum dihitung'}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs text-accent">
                    <span>Status Jarak</span>
                    <span className="font-bold">Haversine 1.6x Terkalibrasi</span>
                  </div>

                  {/* R4 — Kartu buku alamat terkait reservasi (bukan tebakan dari teks) */}
                  {(() => {
                    const card = (displayReservation as any).customer_address;
                    if (!card) return null;
                    return (
                      <div className="flex justify-between text-xs">
                        <span className="text-ink-3">Kartu Alamat</span>
                        <span className="text-ink font-bold">
                          {card.label}
                          {` (${card.is_primary ? 'Utama' : 'Kedua'})`}
                          {card.ongkir != null ? ` · Ongkir Rp ${Number(card.ongkir).toLocaleString('id-ID')}` : ''}
                        </span>
                      </div>
                    );
                  })()}

                  {/* Foto Depan Rumah & Landmark Patokan (Micro-Task 5.1: prioritas kartu, V6 & V10) */}
                  {(() => {
                    const card = (displayReservation as any).customer_address;
                    const prefs = displayReservation.customer?.preferences as any;
                    const housePhoto = prefs?.house_photo_url;
                    const effectiveLandmark = card?.landmark || prefs?.landmark;
                    const effectiveLat = (card?.lat ?? displayReservation.customer?.lat) || null;
                    const effectiveLng = (card?.lng ?? displayReservation.customer?.lng) || null;
                    const effectiveAddress = [
                      card?.address || prefs?.address || (displayReservation.customer as any)?.address,
                      card?.kelurahan || prefs?.kelurahan || displayReservation.customer?.kelurahan,
                      card?.kecamatan || prefs?.kecamatan || displayReservation.customer?.kecamatan,
                      card?.kota || displayReservation.customer?.kota,
                    ].filter(Boolean).join(', ');
                    const locSource = card?.location_source ?? card?.locationSource ?? (displayReservation.customer as any)?.location_source ?? null;
                    const mapsUrl = effectiveLat && effectiveLng ? getGoogleMapsDirectionUrl(effectiveLat, effectiveLng, effectiveAddress || null, locSource) : null;
                    const locBadge = getLocationBadgeConfig({ location_source: locSource, preferences: prefs });

                    if (!housePhoto && !effectiveLandmark && !mapsUrl) {
                      return (
                        <div className="mt-2 pt-2 border-t border-divider">
                          <button
                            type="button"
                            onClick={() => onOpenEditLocation?.(displayReservation)}
                            className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-surface hover:bg-accent-soft dark:hover:bg-fill-2 text-accent text-xs font-semibold border border-dashed border-accent/40 transition shadow-xs"
                          >
                            <Camera size={13} />
                            <span>+ Tambah Foto Rumah & Patokan</span>
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div className="mt-2 pt-2 border-t border-divider space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-accent font-bold uppercase tracking-wider block">
                            Panduan Lokasi & Foto Rumah
                          </span>
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${locBadge.badgeClass}`} title="Status akurasi titik lokasi">
                            {locBadge.label}
                          </span>
                          <div className="flex items-center space-x-2">
                            {mapsUrl && (
                              <a
                                href={mapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[11px] text-accent hover:underline font-semibold flex items-center gap-1"
                              >
                                <Navigation size={11} />
                                <span>Maps</span>
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => setAddressBookOpen(true)}
                              className="text-[11px] text-accent hover:underline font-semibold flex items-center gap-1"
                              title="Edit / pilih kartu alamat, patokan, dan titik koordinat"
                            >
                              <PenLine size={11} />
                              <span>Edit</span>
                            </button>
                          </div>
                        </div>

                        {housePhoto && (
                          <div
                            onClick={() => onHousePhotoView?.(housePhoto)}
                            className="flex items-center gap-2.5 p-2 rounded-xl bg-surface border border-divider cursor-pointer"
                          >
                            <div className="h-14 w-14 rounded-xl bg-fill-1 dark:bg-surface overflow-hidden flex-shrink-0 relative group border border-divider">
                              <img
                                src={housePhoto}
                                alt="Foto Depan Rumah"
                                className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                              />
                              <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity">
                                <Maximize2 size={14} />
                              </div>
                            </div>
                            <div className="flex-1 min-w-0">
                              <span className="text-[10px] font-bold text-accent uppercase tracking-wider block">
                                Foto Tampak Depan Rumah
                              </span>
                              {effectiveLandmark ? (
                                <p className="text-xs text-ink font-semibold mt-0.5 leading-snug">
                                  Patokan: {effectiveLandmark}
                                </p>
                              ) : (
                                <p className="text-[11px] text-ink-3">Foto panduan tersimpan</p>
                              )}
                              {prefs?.location_updated_by_staff_name && (
                                <p className="text-[10px] text-ink-3 mt-0.5">
                                  Diperbarui oleh: {prefs.location_updated_by_staff_name}
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        {!housePhoto && effectiveLandmark && (
                          <div className="p-2 rounded-xl bg-surface border border-divider text-xs">
                            <span className="text-[10px] font-bold text-accent uppercase tracking-wider block">
                              Patokan Rumah
                            </span>
                            <p className="text-xs text-ink font-semibold mt-0.5">{effectiveLandmark}</p>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* Bukti Bayar (upload + lihat) */}
                <div className="p-3.5 rounded-xl bg-surface-2 border border-divider space-y-2">
                  <span className="text-[11px] text-ink-3 font-bold block uppercase">Bukti Bayar</span>
                  {(() => {
                    const proofEval = evaluatePaymentProof(displayReservation);
                    if (!proofEval.isMismatch) return null;
                    return (
                      <div className="p-2.5 rounded-xl bg-danger-soft border border-danger-line text-danger text-xs space-y-1">
                        <div className="flex items-center gap-1.5 font-bold text-danger">
                          <AlertTriangle size={13} className="shrink-0" />
                          <span>Peringatan: Nominal Bukti Transfer Tidak Sesuai</span>
                        </div>
                        <div className="text-[11px] grid grid-cols-2 gap-1 pt-1 border-t border-danger-line">
                          <div>Tagihan Resmi: <strong className="text-xs">Rp {proofEval.totalExpected.toLocaleString('id-ID')}</strong></div>
                          <div>Nominal di Struk: <strong className="text-xs text-danger font-extrabold">Rp {proofEval.receiptAmount?.toLocaleString('id-ID')}</strong></div>
                        </div>
                        <div className="text-[11px] font-semibold text-danger">
                          Selisih: {proofEval.isUnderpaid ? `Kurang Rp ${Math.abs(proofEval.difference).toLocaleString('id-ID')}` : `Lebih Rp ${proofEval.difference.toLocaleString('id-ID')}`}
                        </div>
                      </div>
                    );
                  })()}
                  {displayReservation.proof_url ? (
                    <div className="space-y-2">
                      <div className="flex items-center space-x-2.5">
                        {isRenderableImageProof(displayReservation.proof_url) ? (
                          <img
                            src={displayReservation.proof_url}
                            alt="Bukti bayar"
                            className="h-14 w-14 object-cover rounded-lg border border-divider shadow-xs bg-surface"
                          />
                        ) : (
                          <div
                            className="h-14 w-14 rounded-lg border border-divider shadow-xs bg-surface flex items-center justify-center"
                            title="Bukti berupa dokumen (PDF)"
                          >
                            <FileText size={20} className="text-ink-3" />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-ink-2 truncate">
                            Metode: <span className="font-bold text-ink">{getPaymentMethodLabel(displayReservation.payment_method)}</span>
                          </p>
                          <p className="text-[10px] text-ink-3">Bukti tersimpan (versi ringan)</p>
                        </div>
                        <button
                          onClick={() => onProofView?.(displayReservation)}
                          className="p-2 rounded-lg bg-accent-soft hover:bg-accent-soft dark:bg-accent-soft dark:hover:bg-accent-hover/30 text-accent border border-divider dark:border-accent/40 transition flex items-center justify-center"
                          title="Lihat Detail Bukti Bayar"
                        >
                          <Eye size={15} />
                        </button>
                        <button
                          aria-label="Hapus Bukti Bayar"
                          onClick={handleProofRemoveClick}
                          disabled={proofUploading}
                          className="p-2 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/30 dark:hover:bg-rose-950/50 text-rose-600 dark:text-danger border border-rose-200 dark:border-rose-900/40 transition flex items-center justify-center disabled:opacity-50"
                          title="Hapus Bukti Bayar"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {/* Verifikasi Pembayaran oleh CS/Admin */}
                      {(() => {
                        const verified = isPaymentVerified(displayReservation);
                        const paymentState = getReservationPaymentState(displayReservation);
                        if (verified) {
                          return (
                            <div className="pt-2 border-t border-divider flex items-center justify-between text-[11px] text-success font-semibold">
                              <span className="flex items-center gap-1">
                                <CheckCircle size={13} />
                                <span>Pembayaran Telah Diverifikasi Lunas</span>
                              </span>
                              <span className="text-ink-3 text-[10px]">
                                {formatWib((displayReservation.payment_verified_at || displayReservation.purchase_occurred_at) as string, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </div>
                          );
                        }
                        return (
                          <div className="pt-2 border-t border-divider space-y-2">
                            {paymentState.state === 'PERLU_VERIFIKASI' && (
                              <p className="text-[10px] text-warning font-semibold">
                                Bukti/jejak bayar ada, tapi belum diverifikasi kasir. Jangan tandai lunas sebelum dicek.
                              </p>
                            )}
                            <button
                              type="button"
                              aria-label="Verifikasi Pembayaran Lunas (Transfer)"
                              onClick={() => {
                                const rawMethod = String(displayReservation.payment_method || 'TRANSFER').toUpperCase();
                                const method: 'CASH' | 'TRANSFER' | 'QRIS' = rawMethod === 'CASH' || rawMethod === 'QRIS' ? rawMethod : 'TRANSFER';
                                void handleVerifyPaymentClick(method);
                              }}
                              disabled={verifyingPayment}
                              className="w-full py-2 px-3 rounded-xl bg-accent hover:bg-accent-hover text-on-solid text-xs font-bold transition flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              {verifyingPayment ? (
                                <>
                                  <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                                  <span>Memverifikasi...</span>
                                </>
                              ) : (
                                <>
                                  <CheckCircle size={14} />
                                  <span>Verifikasi Pembayaran Lunas (Transfer)</span>
                                </>
                              )}
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {(() => {
                        const verified = isPaymentVerified(displayReservation);
                        const paymentState = getReservationPaymentState(displayReservation);
                        const hasProofEvidence =
                          Boolean(displayReservation.proof_url)
                          || Boolean((displayReservation as any).receipt_reference)
                          || (typeof (displayReservation as any).receipt_amount === 'number' && Number((displayReservation as any).receipt_amount) > 0);
                        const legacyAnomaly = !verified && !hasProofEvidence && Boolean(displayReservation.purchase_occurred_at);
                        if (legacyAnomaly) {
                          return (
                            <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20 p-3 space-y-2">
                              <p className="text-[11px] font-semibold text-amber-800 dark:text-warning">Anomali data lama: tercatat lunas tanpa bukti verifikasi kasir.</p>
                              <p className="text-[10px] text-ink-2">Pilih tindakan yang benar. Jangan tandai lunas bila uang belum diterima.</p>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleVerifyPaymentClick('CASH')}
                                  disabled={verifyingPayment || unmarkingLegacy}
                                  className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50"
                                >
                                  {verifyingPayment ? 'Memproses...' : 'Verifikasi Lunas Tunai'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setShowUnmarkReason((v) => !v)}
                                  disabled={verifyingPayment || unmarkingLegacy}
                                  className="flex-1 py-2 px-3 rounded-lg bg-white border border-rose-300 text-rose-700 hover:bg-rose-50 text-[11px] font-bold disabled:opacity-50"
                                >
                                  {showUnmarkReason ? 'Tutup Alasan' : 'Tandai Belum Bayar (Data Lama)'}
                                </button>
                              </div>
                              {showUnmarkReason && (
                                <div className="rounded-lg border border-rose-200 bg-white p-2 space-y-2">
                                  <label className="block text-[10px] font-semibold text-ink-2">Alasan (wajib, minimal 5 karakter)</label>
                                  <select
                                    className="w-full text-[11px] border border-slate-200 rounded-md px-2 py-1.5 bg-white"
                                    value={unmarkReason}
                                    onChange={(e) => setUnmarkReason(e.target.value)}
                                  >
                                    <option value="Data lama tercatat lunas tanpa bukti verifikasi kasir">Data lama tercatat lunas tanpa bukti verifikasi kasir</option>
                                    <option value="Uang belum diterima / belum ada bukti bayar">Uang belum diterima / belum ada bukti bayar</option>
                                    <option value="Salah input admin sebelumnya">Salah input admin sebelumnya</option>
                                  </select>
                                  <textarea
                                    className="w-full text-[11px] border border-slate-200 rounded-md px-2 py-1.5 min-h-[56px]"
                                    value={unmarkReason}
                                    onChange={(e) => setUnmarkReason(e.target.value)}
                                    placeholder="Tulis alasan singkat..."
                                  />
                                  <button
                                    type="button"
                                    onClick={() => void handleUnmarkLegacyPaymentClick()}
                                    disabled={verifyingPayment || unmarkingLegacy || unmarkReason.trim().length < 5}
                                    className="w-full py-2 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold disabled:opacity-50"
                                  >
                                    {unmarkingLegacy ? 'Memproses...' : 'Simpan: Tandai Belum Bayar'}
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        }
                        if (paymentState.state === 'PERLU_VERIFIKASI') {
                          return (
                            <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20 p-3">
                              <p className="text-[11px] font-semibold text-amber-800 dark:text-warning">Status: Perlu Verifikasi Admin.</p>
                              <p className="text-[10px] text-ink-2 mt-1">Ada jejak pembayaran tapi belum diverifikasi kasir.</p>
                            </div>
                          );
                        }
                        return null;
                      })()}
                      <button
                        onClick={() => proofFileInputRef.current?.click()}
                        disabled={proofUploading}
                        className="w-full py-3 rounded-xl border-2 border-dashed border-divider hover:border-accent hover:bg-accent-soft/20 text-xs text-ink-2 hover:text-accent font-semibold transition flex items-center justify-center space-x-2 disabled:opacity-50"
                      >
                        {proofUploading ? (
                          <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent"></div>
                        ) : (
                          <Upload size={14} />
                        )}
                        <span>{proofUploading ? 'Menyimpan...' : 'Unggah Bukti Bayar (maks 8 MB)'}</span>
                      </button>
                    </div>
                  )}
                  <input
                    ref={proofFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleProofPick}
                  />
                </div>
              </div>

              {/* Edit Schedule section */}
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-surface-2 border border-divider space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-ink-3 font-bold block uppercase">Layanan &amp; Jadwal</span>
                    <span className="font-bold text-xs text-accent font-mono">
                      {displayReservation.purchase_value ? `Rp ${displayReservation.purchase_value.toLocaleString('id-ID')}` : 'Rp -'}
                    </span>
                  </div>

                  {displayReservation.discount_amount && displayReservation.discount_amount > 0 ? (
                    <div className="flex items-center justify-between text-[11px] text-rose-600 dark:text-rose-400 font-semibold px-1">
                      <span>Diskon Promo:</span>
                      <span>- Rp {displayReservation.discount_amount.toLocaleString('id-ID')}</span>
                    </div>
                  ) : null}

                  <div className="p-2.5 rounded-xl bg-surface border border-divider space-y-1">
                    <span className="text-[10px] font-bold text-accent uppercase tracking-wider block">
                      {displayReservation.treatment_category}
                    </span>
                    <p className="text-xs font-semibold text-ink">
                      {getCleanTreatmentName(displayReservation.treatment_detail)}
                    </p>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {getTotalDurationLabel(displayReservation.treatment_detail) && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-fill-1 dark:bg-surface border border-divider text-[10px] font-bold text-ink-2">
                          {getTotalDurationLabel(displayReservation.treatment_detail)}
                        </span>
                      )}
                    </div>
                  </div>

                  <span className="text-[11px] text-ink-3 font-bold block uppercase pt-1">Atur Jam Jadwal</span>
                  <input
                    type="datetime-local"
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    className="w-full p-2 bg-surface border border-divider rounded-lg text-xs text-ink focus:outline-none focus:border-accent shadow-xs"
                  />
                  <button
                    onClick={handleSaveEditDate}
                    className="w-full py-2 bg-accent hover:bg-accent-hover text-accent-ink rounded-lg text-xs font-semibold transition shadow-xs"
                  >
                    Simpan Jadwal Kunjungan
                  </button>
                </div>

                {/* Staff Assignment */}
                <div className="p-3.5 rounded-xl bg-surface-2 border border-divider space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-ink-3 font-bold block uppercase">Penugasan Staff / Terapis</span>
                    {user?.id && displayReservation.assigned_staff_id !== user.id && (
                      <button
                        type="button"
                        onClick={() => handleAssignStaffClick(user.id)}
                        disabled={assigningStaff}
                        className="text-[10px] text-accent font-bold hover:underline flex items-center gap-1 cursor-pointer bg-success-soft px-2 py-0.5 rounded-md border border-success-line"
                      >
                        <span>Tugaskan ke Saya</span>
                      </button>
                    )}
                  </div>
                  <select
                    value={displayReservation.assigned_staff_id || ''}
                    onChange={(e) => handleAssignStaffClick(e.target.value || null)}
                    disabled={assigningStaff}
                    className="w-full p-2 bg-surface border border-divider rounded-lg text-xs text-ink focus:outline-none focus:border-accent shadow-xs"
                  >
                    <option value="">-- Belum Ditugaskan --</option>
                    {staffList
                      .filter((s) => s.active !== false || s.id === displayReservation.assigned_staff_id)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} {s.active === false ? '(Nonaktif)' : ''}
                        </option>
                      ))}
                  </select>
                  {displayReservation.assigned_staff && (
                    <p className="text-xs text-accent font-bold">
                      Ditugaskan ke: {displayReservation.assigned_staff.name}
                    </p>
                  )}
                </div>

                {/* Google Calendar sync notifier */}
                {googleCalendarMockActive && (
                  <div className="p-3 rounded-xl bg-warning-soft border border-warning-line text-warning flex items-start space-x-2.5 text-xs">
                    <AlertTriangle className="flex-shrink-0 mt-0.5 text-warning" size={15} />
                    <div>
                      <p className="font-bold">Google Calendar: Mode Mock Aktif</p>
                      <p className="mt-0.5 text-[10px] text-warning">
                        Sinkronisasi berjalan dalam simulasi lokal.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Raw Text Log */}
            <div className="space-y-1.5">
              <span className="text-[11px] text-ink-3 font-bold block uppercase flex items-center space-x-1">
                <FileText size={12} />
                <span>Format Teks Chat Asli / Detail</span>
              </span>
              <pre className="p-3 bg-surface-2 border border-divider rounded-xl text-[11px] text-ink-2 font-mono overflow-auto max-h-28 whitespace-pre-wrap break-all">
                {displayReservation.raw_text}
              </pre>
            </div>

            {/* Meta CAPI Status Badge — terpisah dari tombol operasional */}
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-[10px] font-bold text-ink-3 uppercase tracking-wider">Meta CAPI:</span>
              {(reservation as any).purchase_event_sent_at ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-success-soft border border-success-line text-success font-semibold">
                  ✓ Purchase Terkirim {formatWib((reservation as any).purchase_event_sent_at, { day: '2-digit', month: 'short', year: 'numeric' })}
                </span>
              ) : (reservation as any).purchase_review_status === 'ignored_outlier' ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-fill-1 border border-divider text-ink-2 font-semibold">
                  Diabaikan (Outlier)
                </span>
              ) : (reservation as any).purchase_review_status === 'pending' ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-warning-soft border border-warning-line text-warning font-semibold">
                  ⏳ Dalam Antrean Queue
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-surface-2 border border-divider text-ink-2 font-semibold">
                  Belum Terkirim
                </span>
              )}
            </div>

            {/* Actions button footer */}
            <div className="pt-3.5 border-t border-divider flex flex-col-reverse sm:flex-row gap-2.5 sm:gap-2 justify-between items-stretch sm:items-center">
              {/* Left Action Group: Batalkan & Hapus */}
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                {displayReservation.status !== 'cancelled' && (
                  <button
                    onClick={handleCancelClick}
                    className="flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-amber-800 dark:text-warning hover:bg-amber-100 dark:hover:bg-amber-950/50 transition text-xs font-semibold flex items-center space-x-1.5 shadow-xs cursor-pointer"
                    title="Batalkan reservasi (Status berubah menjadi Cancelled)"
                  >
                    <X size={14} />
                    <span>Batalkan</span>
                  </button>
                )}

                <button
                  onClick={handleDeletePermanentClick}
                  className="flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 text-rose-700 dark:text-danger hover:bg-rose-100 dark:hover:bg-rose-950/50 transition text-xs font-semibold flex items-center space-x-1.5 shadow-xs cursor-pointer"
                  title="Pindahkan ke arsip (disimpan 60 hari dan dapat dipulihkan)"
                >
                  <Trash2 size={14} />
                  <span>Arsipkan</span>
                </button>
              </div>

              {/* Right Action Group: Edit, Riwayat Chat, Invoice WA, Action Status */}
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  onClick={() => setIsEditing(true)}
                  className="flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-xl bg-surface border border-emerald-300 dark:border-emerald-700 text-accent hover:bg-emerald-50 dark:hover:bg-fill-2 transition text-xs font-bold flex items-center space-x-1.5 shadow-2xs cursor-pointer"
                  title="Buka Form Ubah Jadwal/Data Reservasi"
                >
                  <PenLine size={13} />
                  <span>Edit Reservasi</span>
                </button>

                {displayReservation.customer?.id && onOpenChatHistory && (
                  <button
                    onClick={() =>
                      onOpenChatHistory(
                        displayReservation.customer?.id!,
                        displayReservation.customer?.name || undefined,
                        displayReservation.customer?.phone || undefined
                      )
                    }
                    className="flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-900/40 text-sky-700 dark:text-info hover:bg-sky-100 dark:hover:bg-sky-950/50 transition text-xs font-semibold flex items-center space-x-1.5 shadow-xs cursor-pointer"
                    title="Lihat riwayat chat WhatsApp customer ini"
                  >
                    <MessageSquare size={14} className="text-info" />
                    <span>Riwayat Chat</span>
                  </button>
                )}

                <button
                  aria-label="Salin rincian format reservasi & payment untuk WhatsApp"
                  onClick={handleCopyInvoice}
                  className={`flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center space-x-1.5 transition cursor-pointer ${
                    copiedInvoice
                      ? 'bg-success-soft text-success border-success-line'
                      : 'bg-surface border-divider text-ink hover:bg-fill-1 shadow-xs'
                  }`}
                  title="Salin rincian format reservasi & payment untuk WhatsApp"
                >
                  <Receipt size={14} className={copiedInvoice ? 'text-success' : 'text-accent'} />
                  <span>{copiedInvoice ? 'Invoice Tersalin!' : 'Salin Invoice WA'}</span>
                </button>

                {displayReservation.status === 'hold' && (
                  <button
                    onClick={handleConfirmClick}
                    className="flex-1 sm:flex-initial justify-center px-5 py-2 rounded-xl bg-accent text-accent-ink hover:bg-accent-hover text-xs font-semibold flex items-center space-x-1.5 transition shadow-xs cursor-pointer"
                  >
                    <Check size={14} />
                    <span>Konfirmasi / Jadwalkan</span>
                  </button>
                )}

                {displayReservation.status === 'confirmed' && (
                  <button
                    onClick={handleCompleteClick}
                    className="flex-1 sm:flex-initial justify-center px-5 py-2 rounded-xl bg-info hover:bg-info-hover text-on-solid text-xs font-semibold flex items-center space-x-1.5 transition shadow-xs cursor-pointer"
                  >
                    <CheckCircle size={14} />
                    <span>Tandai Selesai</span>
                  </button>
                )}

                {displayReservation.status === 'completed' && (
                  <div className="flex items-center space-x-2">
                    <span className="px-3 py-1.5 rounded-xl bg-info-soft border border-info-line text-info text-xs font-bold flex items-center space-x-1">
                      <CheckCheck size={14} className="text-info" />
                      <span>Treatment Selesai</span>
                    </span>
                    <button
                      onClick={() => handleStatusChangeClick('confirmed')}
                      className="px-2.5 py-1.5 rounded-xl bg-surface border border-divider text-ink-2 hover:text-ink dark:hover:text-ink text-xs font-semibold transition cursor-pointer"
                      title="Kembalikan ke status Terjadwal"
                    >
                      Ubah Status
                    </button>
                  </div>
                )}
              </div>
            </div>
        </div>
      </Modal>
      {addressBookOpen && addressBookCustomerId && (
        <AddressBookDrawer
          customer={{ id: addressBookCustomerId, name: displayReservation?.customer?.name }}
          initialEditingCardId={displayReservation?.customer_address_id || null}
          onClose={() => setAddressBookOpen(false)}
          onChanged={refreshCanonicalDetail}
        />
      )}
    </>
  );
};