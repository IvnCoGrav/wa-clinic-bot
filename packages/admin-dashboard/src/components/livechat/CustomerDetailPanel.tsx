import React from 'react';
import {
  Tag,
  Receipt,
  Eye,
  MapPin,
  PenLine,
  Calendar,
  ExternalLink,
} from 'lucide-react';
import { SkeletonRows } from '../ui/StateViews';
import { StaffOwnershipBadge } from '../common/StaffOwnershipBadge';
import { CustomerFollowUpSection } from '../customer/CustomerFollowUpSection';
import { CustomerLoyaltyCard } from '../loyalty/CustomerLoyaltyCard';
import { formatClinicalAge } from '../../utils/clinicalAge';
import {
  getLocationBadgeConfig,
  getGoogleMapsDirectionUrl,
} from '../../utils/geoUtils';
import { formatRupiahRingkas as formatRpShort } from '../../utils/money';
import { formatWib } from '../../utils/dateWib';
import { buildReservationHistorySummary } from '../../utils/reservationHistory';
import { filterPatientLabels } from './labelUtils';
import { buildLocationBadgeSource, resolveCustomerActiveLocation } from '../../utils/customerActiveLocation';

export interface CustomerDetailPanelProps {
  customerDetailData: any;
  selectedChat: any;
  customerDetailLoading: boolean;
  savedAddressCount: number;
  onOpenAddressBook: (cid: string, name: string) => void;
  onEditProfile: () => void;
  onSelectReservation: (r: any) => void;
  onViewProofModal: (r: any) => void;
  onRefreshFollowUp: () => Promise<void>;
  /** Mode padat untuk sidebar kanan desktop (340px). */
  compact?: boolean;
  /** Tampilkan tombol aksi (Buku Alamat & Edit Profil) di dalam panel (untuk sidebar). */
  showInlineActions?: boolean;
}

/**
 * Konten detail customer bersama untuk Modal (`LiveChatCustomerModal`) dan
 * Tab Sidebar Kanan (`LiveChatRightSidebar`) agar tidak ada duplikasi UI.
 */
export const CustomerDetailPanel: React.FC<CustomerDetailPanelProps> = ({
  customerDetailData,
  selectedChat,
  customerDetailLoading,
  savedAddressCount,
  onOpenAddressBook,
  onEditProfile,
  onSelectReservation,
  onViewProofModal,
  onRefreshFollowUp,
  compact = false,
  showInlineActions = false,
}) => {
  if (customerDetailLoading) {
    return (
      <div className={compact ? 'p-3' : 'p-5'}>
        <SkeletonRows rows={5} />
      </div>
    );
  }

  const customerId = customerDetailData?.id || selectedChat?.customerId || '';
  const customerName = customerDetailData?.name || selectedChat?.customerName || 'Customer';
  const activeLocation = resolveCustomerActiveLocation(customerDetailData);
  // S2/T2: badge sumber lokasi tidak boleh "bocor" dari root saat sumber adalah kartu.
  const badgeSource = buildLocationBadgeSource(activeLocation, customerDetailData);
  // UX-2: saat reservasi aktif pakai kartu berbeda, tampilkan alamat utama tersimpan.
  const primaryAddr = customerDetailData?.primary_address;
  const showPrimaryHint = activeLocation.source === 'reservation_card'
    && !!primaryAddr
    && (!activeLocation.cardId || !primaryAddr?.id || String(primaryAddr.id) !== String(activeLocation.cardId));
  const primaryHintText = primaryAddr?.label?.trim()
    ? `${primaryAddr.label.trim()} — ${primaryAddr?.address || '-'}`
    : (primaryAddr?.address || '-');
  // UX-3: konteks reservasi aktif + penanda bila kartu aktif sama dengan alamat utama.
  const activeReservation = activeLocation.reservationId
    ? (Array.isArray(customerDetailData?.reservations) ? customerDetailData.reservations : []).find((r: any) => r?.id === activeLocation.reservationId)
    : null;
  const activeReservationWhen = activeReservation?.booking_date
    ? formatWib(activeReservation.booking_date, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    : null;
  const isSameAsPrimary = activeLocation.source === 'reservation_card'
    && !!activeLocation.cardId
    && !!primaryAddr?.id
    && String(activeLocation.cardId) === String(primaryAddr.id);

  return (
    <div className={`${compact ? 'p-3 space-y-3.5' : 'p-5 space-y-5'} text-xs text-ink`}>
      <StaffOwnershipBadge
        variant="banner"
        ownership={(customerDetailData as any)?.staffOwnership ?? selectedChat?.staffOwnership}
        showNew
      />

      {showInlineActions && (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              if (customerId) onOpenAddressBook(customerId, customerName);
            }}
            className="min-h-[36px] px-2.5 py-1.5 bg-surface hover:bg-fill-1 text-ink border border-divider text-[11px] font-bold rounded-xl transition shadow-2xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <MapPin size={13} className="text-accent shrink-0" />
            <span className="truncate">Alamat{savedAddressCount > 0 ? ` (${savedAddressCount})` : ''}</span>
          </button>
          <button
            type="button"
            onClick={onEditProfile}
            className="min-h-[36px] px-2.5 py-1.5 bg-accent-soft hover:bg-accent-soft/80 text-accent border border-accent/30 text-[11px] font-bold rounded-xl transition shadow-2xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <PenLine size={13} className="shrink-0" />
            <span>Edit Profil</span>
          </button>
        </div>
      )}

      {/* Quick Metric Cards */}
      <div className="grid grid-cols-3 gap-2">
        <div className={`${compact ? 'p-2' : 'p-3'} bg-surface-2 border border-divider rounded-xl text-center space-y-0.5`}>
          <p className="text-[10px] text-ink-2 font-semibold uppercase">Total Order</p>
          <p className={`${compact ? 'text-sm' : 'text-base'} font-bold text-ink`}>
            {customerDetailData?.purchaseCount || customerDetailData?.reservations?.length || 0}x
          </p>
        </div>
        <div className={`${compact ? 'p-2' : 'p-3'} bg-surface-2 border border-divider rounded-xl text-center space-y-0.5`}>
          <p className="text-[10px] text-ink-2 font-semibold uppercase">LTV (Value)</p>
          <p className={`${compact ? 'text-sm' : 'text-base'} font-bold text-accent`}>
            {formatRpShort(customerDetailData?.ltv || 0)}
          </p>
        </div>
        <div className={`${compact ? 'p-2' : 'p-3'} bg-surface-2 border border-divider rounded-xl text-center space-y-0.5`}>
          <p className="text-[10px] text-ink-2 font-semibold uppercase">Segment</p>
          <p className="text-xs font-bold text-ink truncate">
            {customerDetailData?.is_legacy_source
              ? 'Legacy'
              : customerDetailData?.purchaseCount > 0
                ? 'Repeat'
                : 'New'}
          </p>
        </div>
      </div>

      {/* Customer Labels Section */}
      <div className="space-y-1.5">
        <h4 className="font-bold text-ink-2 uppercase tracking-wider text-[11px] flex items-center space-x-1.5">
          <Tag size={12} />
          <span>Label Pasien</span>
        </h4>
        <div className="flex flex-wrap gap-1.5">
          {(() => {
            const visibleLabels = filterPatientLabels(customerDetailData?.labels || []);
            if (visibleLabels.length === 0) {
              return <p className="text-ink-3 italic">Belum ada label kustom.</p>;
            }
            return visibleLabels.map((cl: any) => {
              const lbl = cl.label || cl;
              return (
                <span
                  key={lbl.id}
                  className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold text-white shadow-2xs"
                  style={{ backgroundColor: lbl.color || 'rgb(var(--c-accent))' }}
                  title={lbl.description ? `${lbl.name}: ${lbl.description}` : lbl.name}
                >
                  {lbl.name}
                </span>
              );
            });
          })()}
        </div>
      </div>

      {/* Detail Alamat & Lokasi */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1">
          <h4 className="font-bold text-ink-2 uppercase tracking-wider text-[11px] flex items-center space-x-1.5">
            <MapPin size={12} />
            <span>Alamat & Lokasi</span>
          </h4>
          {(() => {
            const badge = getLocationBadgeConfig(badgeSource);
            if (!badge.source) return null;
            return (
              <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${badge.badgeClass}`}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: badge.dotColor }} />
                <span>{badge.label}</span>
                {!compact && customerDetailData?.preferences?.location_refreshed_at ? (
                  <span className="opacity-75 font-normal ml-0.5" title="Terakhir diperbarui via shareloc">
                    • {formatWib(customerDetailData.preferences.location_refreshed_at, { dateStyle: 'short', timeStyle: 'short' })}
                  </span>
                ) : null}
              </span>
            );
          })()}
        </div>
        <div className="p-2.5 bg-surface-2 border border-divider rounded-xl space-y-1.5">
          <div>
            <span className="text-ink-3 text-[10px] block">
              {activeLocation.heading}
              {activeLocation.label ? ` • ${activeLocation.label}` : ''}
              {isSameAsPrimary ? ' (= alamat utama)' : ''}
              {activeReservationWhen ? ` • ${activeReservationWhen}` : ''}
            </span>
            <p className="font-medium text-ink break-words">{activeLocation.address || '-'}</p>
            {activeLocation.isReservationFallback && (
              <p className="text-[10px] text-ink-3 mt-0.5">
                Reservasi aktif belum tertaut ke kartu alamat yang tersimpan — memakai alamat utama.
              </p>
            )}
            {showPrimaryHint && (
              <p className="text-[10px] text-ink-3 mt-0.5">
                Alamat utama tersimpan: {primaryHintText}
              </p>
            )}
            {!showInlineActions && (
              <div className="mt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (customerId) onOpenAddressBook(customerId, customerName);
                  }}
                  className="text-[11px] text-accent hover:underline font-semibold flex items-center space-x-1 cursor-pointer"
                >
                  <MapPin size={11} />
                  <span>Kelola Alamat ({savedAddressCount || 1} tersimpan) →</span>
                </button>
              </div>
            )}
            {activeLocation.landmark && (
              <p className="text-[11px] text-accent mt-0.5 font-medium">
                Patokan: {activeLocation.landmark}
              </p>
            )}
            {activeLocation.kelurahan && (
              <p className="text-[10px] text-ink-3 mt-0.5">Kel. {activeLocation.kelurahan}</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-divider">
            <div>
              <span className="text-ink-3 text-[10px] block">Kecamatan</span>
              <p className="font-medium text-ink truncate">{activeLocation.kecamatan || (activeLocation.source === 'root' ? selectedChat?.kecamatan : null) || '-'}</p>
            </div>
            <div>
              <span className="text-ink-3 text-[10px] block">Kota / Wilayah</span>
              <p className="font-medium text-ink truncate">{activeLocation.kota || (activeLocation.source === 'root' ? selectedChat?.kota : null) || '-'}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-divider">
            <div>
              <span className="text-ink-3 text-[10px] block">Jarak & Ongkir</span>
              {(() => {
                const dKm = activeLocation.distanceKm ?? (activeLocation.source === 'root' ? selectedChat?.distanceKm ?? null : null);
                const fee = activeLocation.ongkir ?? (activeLocation.source === 'root' ? selectedChat?.ongkir ?? null : null);
                if (dKm == null && fee == null) return <p className="font-medium text-ink">-</p>;
                return (
                  <p className="font-medium text-ink">
                    {dKm != null ? `${dKm} km` : '-'} (Rp {Number(fee ?? 0).toLocaleString('id-ID')})
                  </p>
                );
              })()}
            </div>
            <div>
              <span className="text-ink-3 text-[10px] block">Koordinat GPS</span>
              {activeLocation.lat != null && activeLocation.lng != null ? (
                <a
                  href={getGoogleMapsDirectionUrl(activeLocation.lat, activeLocation.lng, activeLocation.address)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-accent hover:underline flex items-center space-x-1"
                >
                  <span>{Number(activeLocation.lat).toFixed(4)}, {Number(activeLocation.lng).toFixed(4)}</span>
                  <ExternalLink size={10} />
                </a>
              ) : (
                <p className="text-ink-3">-</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Children / Anak Data */}
      <div className="space-y-1.5">
        <h4 className="font-bold text-ink-2 uppercase tracking-wider text-[11px]">
          Data Anak / Bayi ({customerDetailData?.children?.length || 0})
        </h4>
        {(customerDetailData?.children || []).length === 0 ? (
          <p className="text-ink-3 italic">Belum ada profil anak terdaftar.</p>
        ) : (
          <div className="space-y-1.5">
            {customerDetailData.children.map((ch: any) => (
              <div key={ch.id} className="p-2.5 bg-surface-2 border border-divider rounded-xl flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-ink truncate">{ch.name}</p>
                  <p className="text-[10px] text-ink-2">
                    {ch.current_age
                      ? `Usia: ${ch.current_age}`
                      : formatClinicalAge(ch.birth_date)
                        ? `Usia: ${formatClinicalAge(ch.birth_date)}`
                        : ch.age_months
                          ? `Usia: ${ch.age_months} bulan`
                          : ch.birth_date
                            ? `Lahir: ${formatWib(ch.birth_date, { day: '2-digit', month: 'short', year: 'numeric' })}`
                            : ch.raw_age_text
                              ? `Usia: ${ch.raw_age_text}`
                              : '-'}
                    {ch.birth_date_source === 'confirmed' ? ' (terkonfirmasi)' : (ch.birth_date_source === 'estimated' || ((ch.birth_date || ch.raw_age_text) && !ch.birth_date_source)) ? ' (estimasi)' : ''}
                    {ch.gender ? ` • ${ch.gender}` : ''}
                  </p>
                </div>
                {ch.notes && <span className="text-[10px] text-ink-3 italic truncate max-w-[120px]">{ch.notes}</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Riwayat Reservasi */}
      <div className="space-y-1.5">
        <h4 className="font-bold text-ink-2 uppercase tracking-wider text-[11px] flex items-center justify-between">
          <span>Riwayat Reservasi ({customerDetailData?.reservations?.length || 0})</span>
        </h4>
        {(customerDetailData?.reservations || []).length === 0 ? (
          <p className="text-ink-3 italic">Belum ada riwayat reservasi.</p>
        ) : (
          <>
            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
              {customerDetailData.reservations.map((r: any) => {
                const history = buildReservationHistorySummary(r);
                return (
                  <div
                    key={r.id}
                    onClick={() => onSelectReservation(r)}
                    className="p-2.5 bg-surface-2 border border-divider hover:border-accent/40 rounded-xl flex items-center justify-between gap-2 transition cursor-pointer hover:bg-fill-1 group"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-ink flex items-center space-x-1.5">
                        <span className="truncate">{history.title}</span>
                        <span className="opacity-0 group-hover:opacity-100 transition-opacity text-[10px] text-accent font-normal flex items-center gap-0.5 shrink-0">
                          <Eye size={10} />
                          <span>Detail</span>
                        </span>
                      </p>
                      <p className="text-[10px] text-ink-2 flex items-center space-x-1">
                        <Calendar size={10} className="shrink-0" />
                        <span className="truncate">{history.schedule}</span>
                      </p>
                      {history.meta && (
                        <p className="text-[10px] text-ink-3 mt-0.5 truncate">{history.meta}</p>
                      )}
                    </div>
                    <div className="flex items-center space-x-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onViewProofModal(r);
                        }}
                        className={`p-1.5 rounded-lg border transition cursor-pointer ${
                          r.proof_url
                            ? 'bg-accent/10 border-accent/30 text-accent hover:bg-accent/20'
                            : 'bg-fill-1 border-divider text-ink-3 hover:text-ink'
                        }`}
                        title={r.proof_url ? 'Lihat Bukti Transfer' : 'Input / Cek Bukti Transfer'}
                      >
                        <Receipt size={13} />
                      </button>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          r.status === 'confirmed' || r.status === 'en_route'
                            ? 'bg-success-soft text-success'
                            : r.status === 'pending'
                              ? 'bg-warning-soft text-warning'
                              : 'bg-fill-1 text-ink'
                        }`}
                      >
                        {r.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="text-[10px] text-ink-3 italic flex items-center space-x-1">
              <Eye size={10} />
              <span>Klik card untuk lihat detail lengkap</span>
            </p>
          </>
        )}
      </div>

      {/* [AG] Ringkasan Kartu Loyalty & Sinkronisasi Kartu Offline */}
      <CustomerLoyaltyCard
        customerId={customerId}
        customerPhone={customerDetailData?.phone || selectedChat?.customerPhone}
      />

      {/* Antrean Follow-Up (reusable modular) */}
      <CustomerFollowUpSection
        customerId={customerId}
        customerPhone={customerDetailData?.phone || selectedChat?.customerPhone}
        customerName={customerDetailData?.name || selectedChat?.customerName}
        followUps={customerDetailData?.follow_ups || []}
        onRefresh={onRefreshFollowUp}
      />
    </div>
  );
};
