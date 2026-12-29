import React, { useState } from 'react';
import { Copy, Map, RefreshCw, AlertTriangle, Phone, Radar, Send } from 'lucide-react';
import { useUiFeedback } from '../common/UiFeedback';
import { DispatchMapModal } from './DispatchMapModal';

/**
 * Widget pemantauan perjalanan terapis untuk Admin CS (sidebar Live Chat).
 * Murni presentational + fetch via props; semua data dari
 * `GET /api/admin/dispatch/trip/:reservationId` (server-side, tenant-aware).
 */

export interface DispatchTripData {
  reservationId: string;
  status?: string;
  otwSentAt?: string | null;
  arrivedAt?: string | null;
  staffName?: string | null;
  staffPhone?: string | null;
  trip: {
    lat: number;
    lng: number;
    speed?: number | null;
    heading?: number | null;
    accuracy?: number | null;
    areaName: string;
    updatedAt: number;
    lastUpdateSec: number;
    /** Provenance titik awal: 'gps' presisi vs estimasi (prev_patient/clinic/staff_base/unknown). */
    originSource?: 'gps' | 'prev_patient' | 'clinic' | 'staff_base' | 'unknown' | null;
  } | null;
  customerCoords?: { lat: number | null; lng: number | null };
  destination?: {
    cardId: string | null;
    isBoundCard: boolean;
    source: 'reservation_card' | 'primary_card' | 'root';
    reservationId: string | null;
    label: string | null;
    address: string;
    kelurahan: string | null;
    kecamatan: string | null;
    kota: string | null;
    lat: number | null;
    lng: number | null;
    addressSource: 'card' | 'profile' | 'profile_newer_pin' | null;
    locationSource: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  } | null;
  remainingKm?: number | null;
  etaMinutes?: number | null;
  isStalledOutsideTarget?: boolean;
  geofenceReason?: string | null;
  geofenceDistanceM?: number | null;
  /** Prediksi keterlambatan (server-computed, murni). */
  delayStatus?: {
    isDelayed: boolean;
    level: 'none' | 'warning' | 'critical';
    delayMinutes: number;
    estimatedArrivalIso: string;
    formattedArrivalWib: string;
    reason: 'OK' | 'NO_SCHEDULE' | 'NO_ETA';
    missedDeparture?: boolean;
    originSource?: 'gps' | 'prev_patient' | 'clinic' | 'staff_base' | 'unknown' | null;
    originName?: string | null;
  } | null;
  readyText?: string;
  /** Draf pesan pemberitahuan keterlambatan (DB-driven, siap salin). */
  delayText?: string;
}

export interface LiveChatDispatchWidgetProps {
  data: DispatchTripData | null;
  loading?: boolean;
  staffName?: string | null;
  onRefresh?: () => void;
  onContactStaff?: () => void;
  /**
   * Fase 3 (plan 2026-10-02): sisipkan draf ke composer chat CS.
   * SENGAJA tidak mengirim langsung — CS tetap menekan Kirim (human-in-the-loop,
   * audit + guard conversation tetap berlaku).
   */
  onInsertText?: (text: string) => void;
  /**
   * Provenance akurasi lokasi pasien (dari server). Bila BUKAN `gps_pin`,
   * CS diingatkan meminta shareloc presisi (insiden Bidan tersasar 2026-09-30).
   */
  locationSource?: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  /**
   * Fase 4: pemicu 1-klik minta shareloc. Parent menyusun draf (tenant-aware) &
   * memasukkannya ke composer; widget tidak mengirim apa pun sendiri.
   */
  onRequestShareloc?: () => void;
}

function formatStale(sec: number | null | undefined): string {
  if (sec == null) return 'belum ada data';
  if (sec < 60) return 'baru saja';
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} menit lalu`;
  const h = Math.floor(m / 60);
  return `${h} jam lalu`;
}

/** Label provenance titik awal (jangan menyamakan base bidan dengan pasien sebelumnya). */
function formatOriginSource(source: string | null | undefined): string {
  switch (source) {
    case 'staff_base':
      return 'Titik awal: base/rumah bidan';
    case 'clinic':
      return 'Titik awal: klinik';
    case 'prev_patient':
      return 'Titik awal estimasi: kunjungan sebelumnya';
    default:
      return 'Titik awal tidak diketahui';
  }
}

export const LiveChatDispatchWidget: React.FC<LiveChatDispatchWidgetProps> = ({
  data,
  loading,
  staffName,
  onRefresh,
  onContactStaff,
  onInsertText,
  locationSource,
  onRequestShareloc,
}) => {
  const { toast } = useUiFeedback();
  const [mapOpen, setMapOpen] = useState(false);

  const trip = data?.trip || null;
  // Passive auto-tracking: tampil bila ada data trip meski `otwSentAt` belum
  // dicatat (Bidan belum klik OTW manual, tetapi telemetry sudah jalan H-30m).
  // STANDBY (plan 2026-09-30): jadwal aktif ada tapi Bidan belum mulai perjalanan
  // → tampilkan kartu persiapan, JANGAN kembalikan null (sidebar CS tak boleh kosong).
  const isActive = !!data && !data.arrivedAt;
  const isStandby = isActive && !data?.otwSentAt && trip == null;
  const isFresh = trip != null && trip.lastUpdateSec < 60;
  const delay = data?.delayStatus || null;
  const isDelayed = !!delay?.isDelayed;
  const destination = data?.destination || null;
  const destinationFallback = [destination?.kelurahan, destination?.kecamatan, destination?.kota]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(', ');
  const destinationAddress = (destination?.address || '').trim() || destinationFallback;
  // UX-1: label kartu ikut ditampilkan agar admin tidak bingung "Tujuan" vs "Posisi Bidan".
  const destinationLabel = destination?.label?.trim()
    ? `${destination.label.trim()} — ${destinationAddress || '-'}`
    : destinationAddress;
  const destinationIsMainAddress = destination?.source === 'primary_card' || destination?.source === 'root';

  const copyReadyText = async () => {
    const text = (data?.readyText || '').trim();
    if (!text) {
      toast('Teks jawaban belum tersedia.', 'error');
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        // Fallback legacy (bukan window.alert/confirm).
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      toast('Teks jawaban disalin ke clipboard.', 'success');
    } catch {
      toast('Gagal menyalin teks jawaban.', 'error');
    }
  };

  const copyDelayText = async () => {
    const text = (data?.delayText || '').trim();
    if (!text) {
      toast('Draf pesan keterlambatan belum tersedia.', 'error');
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      toast('Draf pesan keterlambatan disalin ke clipboard.', 'success');
    } catch {
      toast('Gagal menyalin draf pesan keterlambatan.', 'error');
    }
  };

  if (!isActive) return null;

  const speedKmh = trip?.speed != null ? Math.max(0, trip.speed * 3.6) : null;

  return (
    <div className="rounded-xl border border-divider bg-surface shadow-xs p-3 space-y-3">
      {(isDelayed || delay?.missedDeparture) && (
        <div
          className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1.5 ${
            delay?.level === 'critical'
              ? 'border-danger-line bg-danger-soft text-danger'
              : 'border-warning-line bg-warning-soft text-warning'
          }`}
        >
          <div className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
            <div>
              <span>
                {delay?.missedDeparture && !isDelayed
                  ? `Bidan${staffName ? ` ${staffName}` : ''} belum terdeteksi berangkat (waktu keberangkatan terlewat)`
                  : `Bidan${staffName ? ` ${staffName}` : ''} diprediksi terlambat ${delay?.delayMinutes} menit`}
                {delay?.formattedArrivalWib ? ` (estimasi tiba ±${delay.formattedArrivalWib} WIB)` : ''}.
              </span>
              {(trip?.originSource || delay?.originName) && (
                <span className="block font-normal text-[10px] opacity-80 mt-0.5">
                  Rute dari: {delay?.originName || (trip?.originSource === 'prev_patient' ? 'Pasien sebelumnya' : trip?.originSource === 'staff_base' ? 'Base bidan' : 'Klinik')}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={copyDelayText}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-accent bg-bubble-out hover:bg-accent-soft border border-accent/30 rounded-md px-2 py-1 cursor-pointer transition active:scale-95"
          >
            <Copy size={12} /> Salin Pesan Keterlambatan Pasien
          </button>
        </div>
      )}

      {locationSource === 'estimated_area' && onRequestShareloc && (
        <div className="rounded-lg border border-warning-line bg-warning-soft px-2.5 py-2 text-[11px] text-warning space-y-1.5">
          <div className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
            <span>Lokasi pasien masih berstatus estimasi (belum ada shareloc presisi). Minta shareloc agar Bidan tidak tersasar.</span>
          </div>
          <button
            type="button"
            onClick={onRequestShareloc}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-warning bg-warning-soft hover:bg-warning border border-warning-line rounded-md px-2 py-1"
          >
            <Send size={12} /> Minta Shareloc
          </button>
        </div>
      )}

      {data?.isStalledOutsideTarget && (
        <div className="rounded-lg border border-warning-line bg-warning-soft px-2.5 py-2 text-[11px] text-warning space-y-1.5">
          <div className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" />
            <span>
              Perhatian CS: Bidan{staffName ? ` ${staffName}` : ''} terdeteksi berhenti di luar komplek pasien
              {data?.geofenceDistanceM != null ? ` (~${data.geofenceDistanceM} m)` : ''}. Kemungkinan salah jalan atau
              tertahan tembok pembatas. Silakan konfirmasi arah ke Bidan.
            </span>
          </div>
          <button
            type="button"
            onClick={onContactStaff}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-warning bg-warning-soft hover:bg-warning border border-warning-line rounded-md px-2 py-1"
          >
            <Phone size={12} /> Hubungi Bidan
          </button>
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
          <Radar size={14} className={isStandby ? 'text-ink-2' : isFresh ? 'text-success' : 'text-warning'} />
          <span>{isStandby ? 'Persiapan Perjalanan' : 'Pemantauan Perjalanan'}</span>
        </div>
        <div className="flex items-center gap-1">
          {!isStandby && (
            <span
              className={`w-2 h-2 rounded-full ${isFresh ? 'bg-success' : 'bg-warning'}`}
              title={isFresh ? 'Data terupdate < 1 menit' : 'Data mungkin tertunda'}
            />
          )}
          {onRefresh && (
            <button
              aria-label="Muat ulang"
              type="button"
              onClick={onRefresh}
              className="p-1 rounded-md hover:bg-fill-2 text-ink-2"
              title="Muat ulang"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
          )}
        </div>
      </div>

      {isStandby ? (
        <div className="space-y-2">
          <p className="text-[11px] text-ink-2 leading-relaxed">
            Bidan{staffName ? ` ${staffName}` : ''} belum memulai navigasi / mengirim pesan OTW.
            Jadwal hari ini sudah tercatat &mdash; pemantauan akan aktif otomatis begitu Bidan menekan tombol
            <span className="font-semibold text-ink"> Navigasi</span>.
          </p>
          {destinationLabel && (
            <p className="text-[11px] text-ink-2" title={destinationLabel}>
              <span className="font-semibold text-ink">Tujuan:</span> {destinationLabel}
              {destinationIsMainAddress ? <span className="text-ink-3"> (alamat utama)</span> : null}
              {destination?.addressSource === 'profile_newer_pin' ? <span className="text-ink-3"> (pin profil lebih baru)</span> : null}
            </p>
          )}
          {data?.customerCoords && data.customerCoords.lat != null && data.customerCoords.lng != null && (
            <div className="flex items-center gap-1.5 text-[11px] text-ink-2">
              <Map size={12} /> Lokasi pasien tersimpan, siap dipetakan.
            </div>
          )}
          {onContactStaff && (
            <button
              type="button"
              onClick={onContactStaff}
              className="w-full inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold text-accent bg-bubble-out hover:bg-accent-soft border border-accent/30 rounded-lg px-2 py-2"
            >
              <Phone size={13} /> Hubungi Bidan
            </button>
          )}
        </div>
      ) : trip ? (
        <div className="space-y-1.5">
          {destinationLabel && (
            <p className="text-xs text-ink" title={destinationLabel}>
              <span className="font-semibold text-ink">Tujuan:</span> {destinationLabel}
              {destinationIsMainAddress ? <span className="text-ink-3"> (alamat utama)</span> : null}
              {destination?.addressSource === 'profile_newer_pin' ? <span className="text-ink-3"> (pin profil lebih baru)</span> : null}
            </p>
          )}
          <p className="text-[11px] text-ink-2">
            <span className="font-semibold text-ink-2">Posisi Bidan (GPS):</span> {trip.areaName}
          </p>
          <p className="text-[10px] text-ink-2">Update {formatStale(trip.lastUpdateSec)}</p>
          {trip.originSource && trip.originSource !== 'gps' && (
            <p className="text-[10px] text-warning bg-warning-soft border border-warning-line rounded-md px-1.5 py-0.5 inline-block">
              {formatOriginSource(trip.originSource)} — bukan GPS presisi
            </p>
          )}
          <div className="grid grid-cols-3 gap-2 pt-1">
            <div className="rounded-lg bg-fill-1 px-2 py-1.5 text-center">
              <p className="text-[10px] text-ink-2">Sisa</p>
              <p className="text-xs font-bold text-ink">
                {data?.remainingKm != null ? `${data.remainingKm} km` : '-'}
              </p>
            </div>
            <div className="rounded-lg bg-fill-1 px-2 py-1.5 text-center">
              <p className="text-[10px] text-ink-2">Laju</p>
              <p className="text-xs font-bold text-ink">
                {speedKmh != null ? `${Math.round(speedKmh)} km/j` : '-'}
              </p>
            </div>
            <div className="rounded-lg bg-fill-1 px-2 py-1.5 text-center">
              <p className="text-[10px] text-ink-2">ETA</p>
              <p className="text-xs font-bold text-ink">
                {data?.etaMinutes != null ? `${data.etaMinutes} mnt` : '-'}
              </p>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-ink-2">
          {data?.otwSentAt
            ? 'Bidan sudah OTW menuju lokasi pasien (pelacakan GPS kontinu dinonaktifkan).'
            : 'Menunggu Bidan memulai perjalanan.'}
        </p>
      )}

      {!isStandby && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={copyReadyText}
              className="flex-1 inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold text-accent bg-bubble-out hover:bg-accent-soft border border-accent/30 rounded-lg px-2 py-2"
            >
              <Copy size={13} /> Salin Teks Jawaban Pasien
            </button>
            <button
              type="button"
              onClick={() => setMapOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold text-ink-2 bg-fill-1 hover:bg-fill-2 border border-divider rounded-lg px-2 py-2"
              title="Lihat peta"
            >
              <Map size={13} /> Peta
            </button>
          </div>
          {onInsertText && (data?.readyText || '').trim() && (
            <button
              type="button"
              onClick={() => onInsertText((data?.readyText || '').trim())}
              className="w-full inline-flex items-center justify-center gap-1.5 text-[11px] font-semibold text-on-solid bg-accent hover:bg-accent-hover rounded-lg px-2 py-2"
              title="Sisipkan draf posisi Bidan ke kotak pesan (perlu tekan Kirim)"
            >
              <Send size={13} /> Sisipkan ke Kotak Pesan
            </button>
          )}
        </div>
      )}

      <DispatchMapModal
        open={mapOpen}
        onClose={() => setMapOpen(false)}
        therapist={trip ? { lat: trip.lat, lng: trip.lng } : null}
        customer={
          data?.customerCoords && data.customerCoords.lat != null && data.customerCoords.lng != null
            ? { lat: data.customerCoords.lat, lng: data.customerCoords.lng }
            : null
        }
        areaName={trip?.areaName}
        staffName={staffName}
        isLive={isFresh}
      />
    </div>
  );
};

export default LiveChatDispatchWidget;
