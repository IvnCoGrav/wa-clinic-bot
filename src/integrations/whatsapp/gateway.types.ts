import type { SendFailureKind } from './send-failure';

export type WhatsAppProvider = 'WAHA' | 'WABA';

/**
 * Kontrak bersama metadata atribusi iklan (CTWA Meta) lintas WAHA & WABA.
 * Satu sumber kebenaran agar extractor WAHA dan normalizer WABA tidak menyimpang.
 */
export interface AdReferral {
  ctwaClid?: string;
  sourceId?: string;
  sourceType?: string;
  sourceApp?: string;
  sourceUrl?: string;
  headline?: string;
  body?: string;
}

export interface SendResult {
  success: boolean;
  messageId?: string;
  provider: WhatsAppProvider;
  rawResponse?: unknown;
  /** True bila quote dibatalkan karena provider menolak ID, tetapi pesan utama terkirim. */
  replyToDropped?: boolean;
  error?: { code: string; message: string; isRateLimit?: boolean; httpStatus?: number; kind?: SendFailureKind };
}

export interface TemplateParam {
  type: 'text' | 'currency' | 'date_time';
  value: string;
}

export interface TemplateComponent {
  type: 'header' | 'body' | 'button';
  parameters: TemplateParam[];
}

export interface InteractiveButton {
  id: string;
  title: string; // Maksimal 20 karakter sesuai standar Meta Cloud API
}

export interface SendInteractiveButtonsOptions {
  bodyText: string;
  buttons: InteractiveButton[];
  headerText?: string;
  footerText?: string;
  replyToMessageId?: string;
}

export interface WhatsAppGateway {
  readonly providerType: WhatsAppProvider;
  readonly supportsRevoke: boolean;
  readonly supportsEdit: boolean;
  readonly supportsReaction: boolean;

  sendTextMessage(to: string, text: string, options?: { replyToMessageId?: string }): Promise<SendResult>;

  sendTemplateMessage(
    to: string,
    templateName: string,
    languageCode: string,
    components: TemplateComponent[]
  ): Promise<SendResult>;

  sendImageMessage(to: string, imageUrl: string, caption?: string, options?: { replyToMessageId?: string }): Promise<SendResult>;

  sendReactionMessage?(to: string, messageId: string, emoji: string): Promise<SendResult>;

  sendInteractiveButtons?(
    to: string,
    options: SendInteractiveButtonsOptions
  ): Promise<SendResult>;

  sendTypingIndicator(to: string, incomingMessageId?: string, durationMs?: number): Promise<void>;

  markAsRead(chatId: string, messageId?: string): Promise<void>;

  deleteMessage(chatId: string, messageId: string, everyone?: boolean): Promise<{ success: boolean; error?: string }>;
  editMessage(chatId: string, messageId: string, newText: string): Promise<{ success: boolean; error?: string }>;
  getProfilePicture?(phone: string): Promise<string | null>;
}

export interface NormalizedInboundMessage {
  tenantId: string;
  provider: WhatsAppProvider;
  messageId: string;
  fromNumber: string;
  timestamp: number;
  type: 'text' | 'location' | 'live_location' | 'image' | 'reaction' | 'interactive_button' | 'audio' | 'voice_note' | 'document' | 'video' | 'sticker' | 'contact' | 'order' | 'system' | 'unsupported' | 'unknown';
  text?: string;
  buttonPayload?: { id: string; title: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string; isLive?: boolean; accuracy?: number };
  mediaUrl?: string;
  mediaId?: string;
  caption?: string;
  mimeType?: string;
  contactName?: string;
  phoneNumberId?: string;
  referral?: AdReferral;
  rawPayload: unknown;
}
