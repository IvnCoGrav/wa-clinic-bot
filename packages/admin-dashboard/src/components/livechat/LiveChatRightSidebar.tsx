import React from 'react';
import { Calendar, MessageSquare, PanelRightClose, PanelRightOpen, User } from 'lucide-react';
import { EmptyState } from '../ui/StateViews';
import { CustomerAvatar } from '../common/CustomerAvatar';
import { formatWhatsAppIdentity } from '../../utils/whatsappIdentity';
import { CustomerDetailPanel } from './CustomerDetailPanel';
import { LiveChatStaffTimelineTab } from './LiveChatStaffTimelineTab';
import { LiveChatDispatchWidget, type DispatchTripData } from './LiveChatDispatchWidget';
import type { LiveChatItem } from '../../types/livechat';
import type { TimelineStaffInput } from '../../utils/staffTimeline';

export type RightSidebarTab = 'customer' | 'timeline';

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
 * Sidebar kanan desktop Live Chat (hanya `xl:flex`):
 * - Tab `Detail Customer`
 * - Tab `Timeline Bidan`
 * - + Radar OTW Bidan di bagian atas saat ada perjalanan aktif.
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

  if (!isOpen) {
    return (
      <div className="hidden xl:flex flex-col items-center py-2 px-1 bg-surface border border-divider rounded-2xl shadow-xs shrink-0 gap-2">
        <button
          type="button"
          onClick={onToggleOpen}
          className="p-2 rounded-xl hover:bg-fill-1 text-ink-2 hover:text-accent transition cursor-pointer"
          title="Buka Sidebar Info (Customer & Timeline Bidan)"
          aria-label="Buka Sidebar Info"
        >
          <PanelRightOpen size={16} />
        </button>
        <button
          type="button"
          onClick={() => {
            onChangeTab('customer');
            onToggleOpen();
          }}
          className={`p-2 rounded-xl transition cursor-pointer ${
            activeTab === 'customer' ? 'bg-accent-soft text-accent' : 'text-ink-3 hover:text-ink hover:bg-fill-1'
          }`}
          title="Detail Customer"
          aria-label="Detail Customer"
        >
          <User size={15} />
        </button>
        <button
          type="button"
          onClick={() => {
            onChangeTab('timeline');
            onToggleOpen();
          }}
          className={`p-2 rounded-xl transition cursor-pointer ${
            activeTab === 'timeline' ? 'bg-accent-soft text-accent' : 'text-ink-3 hover:text-ink hover:bg-fill-1'
          }`}
          title="Timeline Bidan Hari Ini"
          aria-label="Timeline Bidan Hari Ini"
        >
          <Calendar size={15} />
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="Sidebar Detail Customer & Timeline Bidan"
      className="hidden xl:flex xl:w-[340px] xl:shrink-0 flex-col h-full bg-surface border border-divider rounded-2xl shadow-xs overflow-hidden min-h-0"
    >
      {/* Tab Header + Collapse */}
      <div className="px-2 py-2 border-b border-divider bg-surface-2 flex items-center justify-between gap-1.5 shrink-0">
        <div className="flex items-center gap-1 flex-1 min-w-0 bg-fill-1 p-0.5 rounded-xl">
          <button
            type="button"
            onClick={() => onChangeTab('customer')}
            className={`flex-1 px-2 py-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              activeTab === 'customer'
                ? 'bg-surface text-ink shadow-2xs'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <User size={13} className={activeTab === 'customer' ? 'text-accent' : ''} />
            <span className="truncate">Customer</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('timeline')}
            className={`flex-1 px-2 py-1.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              activeTab === 'timeline'
                ? 'bg-surface text-ink shadow-2xs'
                : 'text-ink-2 hover:text-ink'
            }`}
          >
            <Calendar size={13} className={activeTab === 'timeline' ? 'text-accent' : ''} />
            <span className="truncate">Timeline Bidan</span>
          </button>
        </div>
        <button
          type="button"
          onClick={onToggleOpen}
          className="p-1.5 rounded-lg hover:bg-fill-1 text-ink-2 hover:text-ink transition cursor-pointer shrink-0"
          title="Ciutkan Sidebar"
          aria-label="Ciutkan Sidebar"
        >
          <PanelRightClose size={15} />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {hasActiveDispatch && (
          <div className="p-2.5 border-b border-divider bg-surface-2/50">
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

        {activeTab === 'customer' ? (
          selectedChat ? (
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
          )
        ) : (
          <LiveChatStaffTimelineTab
            isActive={isOpen && activeTab === 'timeline'}
            staffList={staffList}
            onSelectReservation={onSelectReservation}
          />
        )}
      </div>
    </aside>
  );
};
