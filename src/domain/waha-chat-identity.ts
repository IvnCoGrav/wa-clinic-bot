/**
 * waha-chat-identity.ts — keputusan kanonis identitas chat WAHA saat sync riwayat.
 *
 * Insiden 2026-12-01: chat `@lid` yang tidak bisa dipetakan ke nomor HP sempat
 * disimpan memakai digit LID sebagai "nomor HP" sehingga membuat ratusan
 * customer palsu. Kontrak ini memaksa skip eksplisit, bukan fallback.
 */

export type ChatIdentitySkipReason =
  | 'group_or_broadcast'
  | 'unresolved_lid'
  | 'invalid_phone'
  | 'dummy';

export type ChatIdentityDecision =
  | { action: 'sync'; phone: string; targetChatId: string }
  | { action: 'skip'; reason: ChatIdentitySkipReason };

export function isGroupOrBroadcastChatId(chatId: string): boolean {
  const id = String(chatId || '');
  return id.includes('@g.us') || id.includes('broadcast') || id.includes('@newsletter');
}

export function resolveChatIdentity(input: {
  chatId: string;
  /** Hasil resolusi LID → nomor HP. `null`/undefined berarti gagal dipetakan. */
  resolvedPhone?: string | null;
}): ChatIdentityDecision {
  const chatId = String(input.chatId || '').trim();
  if (!chatId) return { action: 'skip', reason: 'invalid_phone' };
  if (isGroupOrBroadcastChatId(chatId)) return { action: 'skip', reason: 'group_or_broadcast' };

  const isLid = chatId.includes('@lid');
  if (isLid && !input.resolvedPhone) {
    // JANGAN fallback ke digit LID: itu bukan nomor HP dan mencemari database.
    return { action: 'skip', reason: 'unresolved_lid' };
  }

  const phone = String(input.resolvedPhone || chatId.replace(/@.*$/, '')).trim();
  if (!phone || !/^\d+$/.test(phone)) return { action: 'skip', reason: 'invalid_phone' };
  // Nomor dummy sandbox/QA test tidak boleh masuk data WhatsApp asli.
  if (phone.startsWith('6289999')) return { action: 'skip', reason: 'dummy' };

  return {
    action: 'sync',
    phone,
    targetChatId: isLid ? chatId : `${phone}@c.us`,
  };
}
