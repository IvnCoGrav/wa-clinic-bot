import React, { useEffect, useRef, useState } from 'react';
import { Calendar, MessageSquare, PanelRightClose, User, type LucideIcon } from 'lucide-react';
import { EmptyState } from '../ui/StateViews';
import { CustomerAvatar } from '../common/CustomerAvatar';
import { formatWhatsAppIdentity } from '../../utils/whatsappIdentity';
import { CustomerDetailPanel } from './CustomerDetailPanel';
import { LiveChatStaffTimelineTab } from './LiveChatStaffTimelineTab';
import { LiveChatDispatchWidget, type DispatchTripData } from './LiveChatDispatchWidget';
import type { LiveChatItem } from '../../types/livechat';
import type { TimelineStaffInput } from '../../utils/staffTimeline';
import {
  clampRightSidebarWidth,
  RIGHT_SIDEBAR_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_MAX_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
  widthFromDrag,
} from '../../utils/panelResize';

export type RightSidebarTab = 'customer' | 'timeline';

interface SidebarTabDef {
  id: RightSidebarTab;
  label: string;
  icon: LucideIcon;
}

/**
 * Daftar tool sidebar kanan (skalabel ke banyak tab tanpa slider horizontal).
 * Menambah tool baru cukup menambahkan entri di sini.
 */
const SIDEBAR_TABS: SidebarTabDef[] = [
  { id: 'customer', label: 'Detail Customer', icon: User },
  { id: 'timeline', label: 'Jadwal Harian Bidan', icon: Calendar },
];

const RIGHT_SIDEBAR_WIDTH_KEY = 'liveChat:rightSidebarWidth';

export interface LiveChatRightSidebarProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  activeTab: RightSidebarTab;
  onChangeTab: (tab: RightSidebarTab) => void;
  selectedChat: LiveChatItem | null;
  customerDetailData: any;
  customerDetailLoading: boolean;
  savedAddressCount: number;
  onOpenAddressBook: (cid: string, name: string) => void;
  onEditProfile: () => void;
  onSelectReservation: (r: any) => void;
  onViewProofModal: (r: any) => void;
  onRefreshFollowUp: () => Promise<void>;
  staffList: TimelineStaffInput[];
  timelineRefreshKey?: number;
  // Radar OTW Bidan (tampil saat ada perjalanan aktif)
  dispatchTrip: DispatchTripData | null;
  dispatchLoading: boolean;
  dispatchLocationSource?: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
  onRefreshDispatch: () => void;
  onContactStaff: () => void;
  onInsertDispatchDraft: (text: string) => void;
  onRequestSharelocFromDispatch: () => void;
}

/**
 * Sidebar kanan desktop Live Chat (hanya `xl:flex`) dengan pola
 * **Vertical Icon Rail** permanen di tepi kanan (`44px`) + **Content Pane**
 * yang lebarnya dapat digeser (`280-560px`, tersimpan di `localStorage`)
 * dan dapat di-collapse/expand lewat klik ikon aktif.
 */
export const LiveChatRightSidebar: React.FC<LiveChatRightSidebarProps> = ({
  isOpen,
  onToggleOpen,
  activeTab,
  onChangeTab,
  selectedChat,
  customerDetailData,
  customerDetailLoading,
  savedAddressCount,
  onOpenAddressBook,
  onEditProfile,
  onSelectReservation,
  onViewProofModal,
  onRefreshFollowUp,
  staffList,
  timelineRefreshKey = 0,
  dispatchTrip,
  dispatchLoading,
  dispatchLocationSource,
  onRefreshDispatch,
  onContactStaff,
  onInsertDispatchDraft,
  onRequestSharelocFromDispatch,
}) => {
  const hasActiveDispatch =
    !!dispatchTrip &&
    !dispatchTrip.arrivedAt &&
    !['completed', 'cancelled', 'rejected'].includes(String(dispatchTrip.status || ''));

  const activeTabDef = SIDEBAR_TABS.find((t) => t.id === activeTab) || SIDEBAR_TABS[0];

  // Keep-alive Tab Timeline: sekali dibuka, tetap ter-mount agar pindah tab instan 0ms
  const [hasOpenedTimeline, setHasOpenedTimeline] = useState<boolean>(
    () => isOpen && activeTab === 'timeline'
  );
  useEffect(() => {
    if (isOpen && activeTab === 'timeline') {
      setHasOpenedTimeline(true);
    }
  }, [isOpen, activeTab]);

  // Lebar panel dapat digeser (persist di localStorage, dibatasi viewport).
  const [paneWidth, setPaneWidth] = useState<number>(() => {
    try {
      return clampRightSidebarWidth(Number(localStorage.getItem(RIGHT_SIDEBAR_WIDTH_KEY)));
    } catch {
      return RIGHT_SIDEBAR_DEFAULT_WIDTH;
    }
  });
  const [isResizing, setIsResizing] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(RIGHT_SIDEBAR_WIDTH_KEY, String(paneWidth));
    } catch {
      // safe-catch-ok: localStorage bisa diblokir (mode privasi); lebar tetap berfungsi di sesi ini.
    }
  }, [paneWidth]);

  useEffect(() => {
    const onViewportResize = () =>
      setPaneWidth((w) => clampRightSidebarWidth(w, window.innerWidth));
    window.addEventListener('resize', onViewportResize);
    return () => window.removeEventListener('resize', onViewportResize);
  }, []);

  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: paneWidth };
    setIsResizing(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPaneWidth(widthFromDrag(drag.startWidth, drag.startX, e.clientX, window.innerWidth));
  };
  const handleResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    setIsResizing(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  const handleResizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPaneWidth((w) =>
        clampRightSidebarWidth(w + 16, typeof window === 'undefined' ? 0 : window.innerWidth)
      );
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPaneWidth((w) =>
        clampRightSidebarWidth(w - 16, typeof window === 'undefined' ? 0 : window.innerWidth)
      );
    } else if (e.key === 'Home') {
      e.preventDefault();
      setPaneWidth(RIGHT_SIDEBAR_DEFAULT_WIDTH);
    }
  };

  const handleRailClick = (tabId: RightSidebarTab) => {
    if (!isOpen) {
      onChangeTab(tabId);
      onToggleOpen();
      return;
    }
    if (activeTab === tabId) {
      onToggleOpen();
    } else {
      onChangeTab(tabId);
    }
  };

  return (
    <aside
      aria-label="Sidebar Kanan Live Chat"
      className="hidden xl:flex flex-row h-full bg-surface border border-divider rounded-2xl shadow-xs overflow-hidden min-h-0 shrink-0"
    >
      {/* Content Pane (lebar dapat digeser, tampil saat expanded) */}
      {isOpen && (
        <div
          className="relative flex flex-col h-full min-h-0 overflow-hidden"
          style={{ width: `${paneWidth}px`, userSelect: isResizing ? 'none' : undefined }}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Atur lebar panel"
            aria-valuemin={RIGHT_SIDEBAR_MIN_WIDTH}
            aria-valuemax={RIGHT_SIDEBAR_MAX_WIDTH}
            aria-valuenow={paneWidth}
            tabIndex={0}
            title="Geser untuk mengatur lebar panel. Dobel klik untuk reset."
            onPointerDown={handleResizeStart}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeEnd}
            onPointerCancel={handleResizeEnd}
            onDoubleClick={() => setPaneWidth(RIGHT_SIDEBAR_DEFAULT_WIDTH)}
            onKeyDown={handleResizeKeyDown}
            className={`absolute left-0 top-0 bottom-0 z-40 w-2 cursor-col-resize touch-none outline-none focus-visible:bg-accent/40 transition-colors ${
              isResizing ? 'bg-accent/60' : 'bg-transparent hover:bg-accent/30'
            }`}
          />
          {/* Header Judul Tool Aktif */}
          <div className="px-3 py-2 border-b border-divider bg-surface-2 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <activeTabDef.icon size={14} className="text-accent shrink-0" />
              <span className="text-xs font-bold text-ink truncate">
                {activeTabDef.label}
              </span>
            </div>
            <button
              type="button"
              onClick={onToggleOpen}
              className="p-1 rounded-lg hover:bg-fill-1 text-ink-2 hover:text-ink transition cursor-pointer shrink-0"
              title="Ciutkan Panel"
              aria-label="Ciutkan Panel"
            >
              <PanelRightClose size={15} />
            </button>
          </div>

          {/* Radar OTW Bidan (jika ada trip aktif) */}
          {hasActiveDispatch && (
            <div className="p-2.5 border-b border-divider bg-surface-2/50 shrink-0 max-h-[260px] overflow-y-auto">
              <LiveChatDispatchWidget
                data={dispatchTrip}
                loading={dispatchLoading}
                staffName={dispatchTrip?.staffName || null}
                onRefresh={onRefreshDispatch}
                onContactStaff={onContactStaff}
                onInsertText={onInsertDispatchDraft}
                locationSource={dispatchLocationSource}
                onRequestShareloc={onRequestSharelocFromDispatch}
              />
            </div>
          )}

          {/* Body Tool Aktif (keep-alive untuk Timeline setelah pertama dibuka) */}
          <div className={activeTab === 'customer' ? 'flex-1 overflow-y-auto min-h-0' : 'hidden'}>
            {selectedChat ? (
              <>
                <div className="px-3 pt-3 pb-2 border-b border-divider flex items-center gap-2.5">
                  <CustomerAvatar
                    src={customerDetailData?.profile_picture_url || selectedChat.customerProfilePictureUrl}
                    name={customerDetailData?.name || selectedChat.customerName}
                    phone={customerDetailData?.phone || selectedChat.customerPhone}
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-ink truncate">
                      {customerDetailData?.name || selectedChat.customerName || 'Customer'}
                    </p>
                    <p className="text-[11px] text-ink-3 font-mono truncate">
                      {formatWhatsAppIdentity(customerDetailData?.phone || selectedChat.customerPhone, '-')}
                    </p>
                  </div>
                </div>
                <CustomerDetailPanel
                  compact
                  showInlineActions
                  customerDetailData={customerDetailData}
                  selectedChat={selectedChat}
                  customerDetailLoading={customerDetailLoading}
                  savedAddressCount={savedAddressCount}
                  onOpenAddressBook={onOpenAddressBook}
                  onEditProfile={onEditProfile}
                  onSelectReservation={onSelectReservation}
                  onViewProofModal={onViewProofModal}
                  onRefreshFollowUp={onRefreshFollowUp}
                />
              </>
            ) : (
              <div className="p-4">
                <EmptyState
                  icon={<MessageSquare size={22} />}
                  title="Belum ada chat dipilih"
                  description="Pilih percakapan di daftar kiri untuk melihat detail customer aktif."
                />
              </div>
            )}
          </div>
          {hasOpenedTimeline && (
            <div className={activeTab === 'timeline' ? 'flex-1 min-h-0 flex flex-col' : 'hidden'}>
              <LiveChatStaffTimelineTab
                isActive={isOpen && activeTab === 'timeline'}
                staffList={staffList}
                onSelectReservation={onSelectReservation}
                refreshKey={timelineRefreshKey}
              />
            </div>
          )}
        </div>
      )}

      {/* Permanent Vertical Icon Rail (44px) */}
      <nav
        aria-label="Menu Tool Sidebar Kanan"
        className={`w-11 shrink-0 bg-surface-2 flex flex-col items-center py-2 gap-1.5 ${
          isOpen ? 'border-l border-divider' : ''
        }`}
      >
        {SIDEBAR_TABS.map((tab) => {
          const Icon = tab.icon;
          const isSelected = isOpen && activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleRailClick(tab.id)}
              title={isSelected ? `${tab.label} (klik untuk tutup)` : tab.label}
              aria-label={tab.label}
              aria-pressed={isSelected}
              className={`relative w-8 h-8 rounded-xl flex items-center justify-center transition cursor-pointer ${
                isSelected
                  ? 'bg-accent text-on-solid shadow-2xs'
                  : 'text-ink-2 hover:text-ink hover:bg-fill-1'
              }`}
            >
              <Icon size={16} />
            </button>
          );
        })}
      </nav>
    </aside>
  );
};
