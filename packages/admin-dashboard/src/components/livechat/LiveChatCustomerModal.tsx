import React from 'react';
import { formatWhatsAppIdentity } from '../../utils/whatsappIdentity';
import { Modal } from '../ui/Modal';
import { MapPin, PenLine } from 'lucide-react';
import { CustomerAvatar } from '../common/CustomerAvatar';
import { CustomerDetailPanel } from './CustomerDetailPanel';

export interface LiveChatCustomerModalProps {
  isOpen: boolean;
  customerDetailData: any;
  selectedChat: any;
  customerDetailLoading: boolean;
  savedAddressCount: number;
  onClose: () => void;
  onOpenAddressBook: (cid: string, name: string) => void;
  onEditProfile: () => void;
  onSelectReservation: (r: any) => void;
  onViewProofModal: (r: any) => void;
  onRefreshFollowUp: () => Promise<void>;
}

export const LiveChatCustomerModal: React.FC<LiveChatCustomerModalProps> = ({
  isOpen,
  customerDetailData,
  selectedChat,
  customerDetailLoading,
  savedAddressCount,
  onClose,
  onOpenAddressBook,
  onEditProfile,
  onSelectReservation,
  onViewProofModal,
  onRefreshFollowUp,
}) => {
  if (!isOpen) return null;

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      size="lg"
      bodyClassName="p-0 overflow-hidden flex-1 flex flex-col min-h-0"
      title={
        <span className="flex items-center gap-3 min-w-0">
          <CustomerAvatar
            src={customerDetailData?.profile_picture_url || selectedChat?.customerProfilePictureUrl}
            name={customerDetailData?.name || selectedChat?.customerName}
            phone={customerDetailData?.phone || selectedChat?.customerPhone}
            size="md"
          />
          <span className="truncate">{customerDetailData?.name || selectedChat?.customerName || 'Customer'}</span>
        </span>
      }
      subtitle={formatWhatsAppIdentity(customerDetailData?.phone || selectedChat?.customerPhone, '-')}
    >
      {/* Modal Body */}
      <div className="overflow-y-auto flex-1">
        <CustomerDetailPanel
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
      </div>

      {/* Modal Footer */}
      <div className="p-4 border-t border-divider bg-surface-2 flex justify-end space-x-2">
        <button
          type="button"
          onClick={() => {
            const cid = customerDetailData?.id || selectedChat?.customerId;
            if (cid) onOpenAddressBook(cid, customerDetailData?.name || selectedChat?.customerName);
          }}
          className="min-h-[44px] px-3.5 py-2 bg-surface hover:bg-fill-1 text-ink border border-divider text-xs font-bold rounded-xl transition shadow-xs inline-flex items-center space-x-1.5 active:scale-[0.98] focus-visible:ring-2 cursor-pointer"
          title="Buka Buku Alamat"
        >
          <MapPin size={14} className="text-accent" />
          <span>Buku Alamat{savedAddressCount > 0 ? ` (${savedAddressCount})` : ''}</span>
        </button>
        <button
          type="button"
          onClick={onEditProfile}
          className="min-h-[44px] px-4 py-2 bg-accent-soft hover:bg-accent-soft/80 text-accent border border-accent/30 text-xs font-bold rounded-xl transition shadow-xs flex items-center space-x-1.5 active:scale-[0.98] focus-visible:ring-2 cursor-pointer"
        >
          <PenLine size={14} />
          <span>Edit Profil</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 bg-ink hover:bg-black text-white text-xs font-bold rounded-xl transition shadow-xs cursor-pointer"
        >
          Tutup
        </button>
      </div>
    </Modal>
  );
};
