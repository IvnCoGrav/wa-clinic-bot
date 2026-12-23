/**
 * Pratinjau pesan yang dikutip di dalam gelembung Live Chat. Klik untuk
 * menggulir ke pesan aslinya dan menyorotnya sebentar.
 *
 * Lompatan DOM langsung hanya fallback bila induk tidak memasang `onJump`;
 * induk (LiveChatMessagePane) memasang `onJump` agar target di luar jendela
 * pesan termuat dulu lewat focus-window sebelum dicari di DOM, dan kegagalan
 * diberi umpan balik lewat toast induk / `onJumpFailed`.
 */
import React from 'react';
import { QuotedMessageData } from '../../types/livechat';
import { centerElementInScrollContainer, CHAT_SCROLL_CONTAINER_ATTR } from '../../utils/livechatScroll';

interface LiveChatQuotedPreviewProps {
  quotedMsg: QuotedMessageData;
  customerName?: string | null;
  isCustomer: boolean;
  onJump?: (q: QuotedMessageData) => void | Promise<void>;
  onJumpFailed?: () => void;
}

function jumpToMessage(id?: string | null): boolean {
  if (!id) return false;
  const target = document.getElementById(`msg-${id}`);
  if (!target) return false;
  const container = target.closest(
    `[${CHAT_SCROLL_CONTAINER_ATTR}="true"]`,
  ) as HTMLElement | null;
  centerElementInScrollContainer(container, target, 'smooth');
  target.classList.add('ring-2', 'ring-accent');
  setTimeout(() => target.classList.remove('ring-2', 'ring-accent'), 1200);
  return true;
}

export const LiveChatQuotedPreview: React.FC<LiveChatQuotedPreviewProps> = ({
  quotedMsg,
  customerName,
  isCustomer,
  onJump,
  onJumpFailed,
}) => {
  const handleActivate = () => {
    if (onJump) {
      void onJump(quotedMsg);
      return;
    }
    if (!jumpToMessage(quotedMsg.id || quotedMsg.wa_message_id)) {
      onJumpFailed?.();
    }
  };

  return (
  <div
    role="button"
    tabIndex={0}
    className={`mb-1.5 p-1.5 rounded-md border-l-[3px] text-[11px] leading-snug cursor-pointer transition select-none ${
      isCustomer ? 'bg-black/[0.04] hover:bg-black/[0.07] border-accent' : 'bg-black/[0.05] hover:bg-black/[0.08] border-accent'
    }`}
    onClick={handleActivate}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleActivate();
      }
    }}
    title="Klik untuk melihat pesan asli"
  >
    <p className="font-bold text-[10px] text-accent truncate mb-0.5">
      {quotedMsg.sender_name ||
        (quotedMsg.direction === 'INBOUND' ? customerName || 'Customer' : 'Bidan / CS')}
    </p>
    <p className="text-[11px] text-ink-2 truncate font-sans">
      {quotedMsg.media ? (
        <span className="flex items-center gap-1">
          <span>Foto</span>
          {quotedMsg.content && !/^\[(IMAGE|MEDIA)/.test(quotedMsg.content) && (
            <span>{quotedMsg.content}</span>
          )}
        </span>
      ) : (
        quotedMsg.content || 'Pesan'
      )}
    </p>
  </div>
  );
};
