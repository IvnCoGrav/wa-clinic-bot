/**
 * Deduplikasi pesan thread Live Chat (audit #316).
 *
 * Dulu dedupe memakai "teks + direction identik dalam <2 detik" → pesan SAH
 * yang dikirim beruntun (mis. pasien mengetik "Ya" dua kali, atau admin
 * mengirim template yang sama) dibuang dari riwayat. Dedupe yang benar hanya
 * berdasarkan identitas pesan: `id` internal atau `wa_message_id`.
 */

export interface ThreadMessageLike {
  id?: string | null;
  wa_message_id?: string | null;
  created_at?: string | Date | null;
}

function getMessageTimeMs(m: ThreadMessageLike): number {
  if (!m?.created_at) return 0;
  const ms = new Date(m.created_at).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function dedupeThreadMessages<T extends ThreadMessageLike>(
  messages: T[] | null | undefined
): T[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];

  const seenIds = new Set<string>();
  const seenWaIds = new Set<string>();
  const result: T[] = [];

  for (const message of messages) {
    const id = message?.id ? String(message.id) : '';
    const waId = message?.wa_message_id ? String(message.wa_message_id) : '';

    if (id && seenIds.has(id)) continue;
    if (waId && seenWaIds.has(waId)) continue;

    if (id) seenIds.add(id);
    if (waId) seenWaIds.add(waId);
    result.push(message);
  }

  return result;
}

/**
 * Gabungkan + dedupe + urutkan pesan secara kronologis `(created_at, id)`.
 * Memastikan pesan catch-up yang datang terlambat lewat SSE tidak menempel
 * di bawah bubble yang lebih baru.
 */
export function mergeThreadMessagesChronologically<T extends ThreadMessageLike>(
  messages: T[] | null | undefined
): T[] {
  const deduped = dedupeThreadMessages(messages);
  if (deduped.length <= 1) return deduped;
  return [...deduped].sort((a, b) => {
    const ta = getMessageTimeMs(a);
    const tb = getMessageTimeMs(b);
    if (ta !== tb) return ta - tb;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });
}

/**
 * Perbarui `lastMessageAt` & preview 3 pesan terakhir secara monotonik:
 * pesan catch-up yang lebih lama daripada `lastMessageAt` saat ini tidak
 * memundurkan posisi thread di sidebar maupun menimpa preview pesan terakhir.
 */
export function mergeConversationPreview<
  TChat extends { lastMessageAt?: string | null; lastMessages?: ThreadMessageLike[] },
  TMsg extends ThreadMessageLike
>(
  chat: TChat,
  incoming: TMsg,
  incomingTimeIso: string
): { lastMessageAt: string | null; lastMessages: TMsg[]; isIncomingNewest: boolean } {
  const existingMs = chat.lastMessageAt ? new Date(chat.lastMessageAt).getTime() : 0;
  const incomingMs = new Date(incomingTimeIso).getTime();
  const validIncoming = Number.isFinite(incomingMs) && incomingMs > 0;
  const isIncomingNewest = !existingMs || (validIncoming && incomingMs >= existingMs);

  const nextLastMessageAt = isIncomingNewest
    ? incomingTimeIso
    : chat.lastMessageAt ?? null;

  const combined = mergeThreadMessagesChronologically([
    ...((chat.lastMessages as TMsg[] | undefined) || []),
    incoming,
  ]);
  const lastMessages = combined.slice(-3);

  return {
    lastMessageAt: nextLastMessageAt,
    lastMessages,
    isIncomingNewest,
  };
}
