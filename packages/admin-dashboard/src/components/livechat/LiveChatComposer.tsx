// Catatan kontrak error: catch kosong di komponen ini adalah draf lokal,
// emoji favorit, dan pemilihan teks — semuanya pelengkap. Pengiriman pesan
// tetap memberi toast galat sendiri di pemanggilnya.
import React, {
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
  useImperativeHandle,
  forwardRef,
} from 'react';
import {
  Send,
  X,
  Plus,
  Loader,
  Smile,
  Zap,
  Calendar,
  CalendarPlus,
  Receipt,
  ImagePlus,
  Wand2,
  Reply,
  Lock,
  LockOpen,
  StickyNote,
  QrCode,
  Image as ImageIcon,
  FileText,
  Bot,
} from 'lucide-react';

/**
 * LiveChatComposer — input balasan Live Chat mandiri (Fase A v3).
 *
 * Tujuan fondasional: mengisolasi siklus render pengetikan dari
 * LiveChatMonitor (6.2k baris) sehingga keystroke di mobile (Safari iOS)
 * tidak me-render ulang thread/sidebar. Input bersifat uncontrolled
 * (contentEditable + ref); ke parent hanya naik transisi kosong<->terisi
 * via `onTextChange` dan presence via `onTyping` (debounce 500ms).
 */

export interface ComposerQuickReply {
  id: string;
  shortcut: string;
  title: string;
  content: string;
  category: string | null;
  media_type?: string | null;
  image_url?: string | null;
  mime_type?: string | null;
}

export interface ComposerReplyTarget {
  senderLabel: string;
  preview: string;
}

export interface ComposerImage {
  preview: string;
}

export interface LiveChatComposerProps {
  conversationId: string;
  sending?: boolean;
  generatingDraft?: boolean;
  replyingTo?: ComposerReplyTarget | null;
  selectedImage?: ComposerImage | null;
  quickReplies?: ComposerQuickReply[];
  onTextChange?: (text: string, isNotEmpty: boolean) => void;
  onTyping?: (isTyping: boolean) => void;
  /** onSend: isInternal=true bila mode catatan internal (gembok) aktif. */
  onSend?: (text: string, isInternal?: boolean) => void;
  /** Interpolasi template di parent (butuh data customer); kembalikan teks final untuk disisipkan. */
  onApplyQuickReply?: (qr: ComposerQuickReply) => string;
  onPickImage?: () => void;
  /** FASE 4: tempel gambar/screenshot dari clipboard langsung jadi lampiran. */
  onPasteImageFile?: (file: File) => void;
  onRemoveImage?: () => void;
  onCancelReply?: () => void;
  onGenerateAiDraft?: () => void;
  onOpenSchedule?: () => void;
  onOpenQuickHold?: () => void;
  onOpenQuickReservation?: () => void;
  onGenerateInvoice?: () => void;
  /** Fase 5: true bila percakapan punya reservasi aktif (confirmed/pending) di kalender —
   *  menentukan label & perilaku aksi invoice (salin vs diarahkan buat reservasi dulu). */
  hasActiveReservation?: boolean;
  onRequestScrollToBottom?: () => void;
  /** FASE 4: status & toggle Chatbot AI global (akses dari thread mobile via menu Tools). */
  chatBotActive?: boolean;
  onToggleGlobalBot?: () => void;
}

export interface LiveChatComposerHandle {
  setText: (text: string) => void;
  clear: () => void;
  focus: () => void;
  closePopovers: () => void;
  getText: () => string;
}

const DRAFT_KEY_PREFIX = 'liveChat:draft:';
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

function loadDraft(convId: string): string {
  if (!convId) return '';
  try {
    const raw = localStorage.getItem(`${DRAFT_KEY_PREFIX}${convId}`);
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (Date.now() - (parsed.timestamp || 0) > DRAFT_TTL_MS) {
          localStorage.removeItem(`${DRAFT_KEY_PREFIX}${convId}`);
          return '';
        }
        return parsed.text || '';
      }
    } catch {
      return raw;
    }
    return '';
  } catch {
    return '';
  }
}

function saveDraft(convId: string, text: string) {
  if (!convId) return;
  try {
    const key = `${DRAFT_KEY_PREFIX}${convId}`;
    if (!text || !text.trim()) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify({ text, timestamp: Date.now() }));
    }
  } catch {}
}

function clearDraft(convId: string) {
  if (!convId) return;
  try {
    localStorage.removeItem(`${DRAFT_KEY_PREFIX}${convId}`);
  } catch {}
}

const DEFAULT_FAVORITE_EMOJIS = [
  '😊', '🙏', '👶', '❤️', '👍', '✅', '✨', '🌸',
  '🥰', '🙌', '🩺', '🗓️', '🍼', '💐', '💬', '🎉',
  '😄', '👌', '💆‍♀️', '💵', '⭐', '☀️', '📞', '💡',
];

const EMOJI_CATEGORIES = [
  {
    id: 'favorites',
    label: 'Favorit & Sering Digunakan',
    icon: '⭐',
    emojis: [] as string[],
  },
  {
    id: 'smileys',
    label: 'Wajah & Ekspresi',
    icon: '😊',
    emojis: [
      '😊', '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '🥹',
      '🥰', '😍', '🤩', '😘', '😗', '😚', '😋', '😛', '😜', '🤪',
      '🤗', '🤭', '🫢', '🤫', '🤔', '🫡', '🤐', '🤨', '😐', '😑',
      '😶', '😏', '😒', '🙄', '😬', '😮‍💨', '🤥', '😌', '😔', '😪',
      '😴', '😷', '🤒', '🤕', '🤢', '🤧', '🥵', '🥶', '🥴', '😵',
      '🤯', '🥳', '🥸', '😎', '🤓', '🧐', '😇', '🤠', '🥺', '😭'
    ],
  },
  {
    id: 'gestures',
    label: 'Tangan & Hati',
    icon: '👍',
    emojis: [
      '👍', '👍🏻', '👍🏼', '👍🏽', '👎', '👌', '👌🏻', '👌🏼', '✌️', '🤞',
      '🫰', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '✋',
      '🤚', '🖐️', '👋', '🤝', '🙏', '🤲', '💪', '👏', '🙌', '🫶',
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🤎', '🖤', '🤍', '💔',
      '❤️‍🔥', '❤️‍🩹', '💖', '💗', '💓', '💞', '💕', '💌', '✨', '⭐',
      '🌟', '💫', '💥', '🔥', '💯', '🎉', '🎊', '💐', '🌸', '🌹'
    ],
  },
  {
    id: 'clinic',
    label: 'Klinik & Bayi',
    icon: '👶',
    emojis: [
      '👶', '👶🏻', '👶🏼', '🧒', '👧', '👦', '👩‍🍼', '👨‍🍼', '🍼', '🤱',
      '🤰', '💆‍♀️', '💆‍♂️', '🧖‍♀️', '🧖‍♂️', '🛁', '🫧', '🧴', '🩺', '🩹',
      '💊', '💉', '🏥', '🗓️', '📅', '⏰', '⏱️', '📍', '🗺️', '🏡',
      '🏠', '🚗', '🛵', '💳', '💵', '🧾', '💰', '🎁', '🎈', '🌿',
      '🌱', '☀️', '🌤️', '🌙', '⭐', '🌈', '☂️', '☕', '🍵', '🍎'
    ],
  },
  {
    id: 'symbols',
    label: 'Simbol',
    icon: '✅',
    emojis: [
      '✅', '✔️', '☑️', '❌', '❎', '❓', '❔', '❗', '❕', '⚠️',
      '⛔', '🚫', '💡', '🔔', '🔕', '📌', '📍', '📞', '📱', '💬',
      '💭', '📝', '📋', '📎', '➡️', '⬅️', '⬆️', '⬇️', '▶️', '⏸️',
      '🔁', '🔂', '🔄', '📢', '📣', '🔍', '🔎', '🔒', '🔓', '🔑',
      '🏷️', '🏧', '🟢', '🟡', '🔴', '⚪', '⚫', '🟦', '🟧', '🟨',
      '🟩', '🟣', '🟤', '🔘', '0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'
    ],
  },
] as const;

function detectSlashToken(text: string): string | null {
  if (!text) return null;
  const tokens = text.split(/\s+/);
  const lastToken = tokens[tokens.length - 1] || '';
  const match = text.match(/(?:^|\s)\/([a-z0-9_-]*)$/i);
  if (match) return match[1].toLowerCase();
  if (lastToken.startsWith('/') && /^\/[a-z0-9_-]*$/i.test(lastToken)) {
    return lastToken.slice(1).toLowerCase();
  }
  return null;
}

type EmojiCategoryId = 'favorites' | 'smileys' | 'gestures' | 'clinic' | 'symbols';

const LiveChatComposerInner = (
  props: LiveChatComposerProps,
  ref: React.Ref<LiveChatComposerHandle>
) => {
  const {
    conversationId,
    sending,
    generatingDraft,
    replyingTo,
    selectedImage,
    quickReplies = [],
    onTextChange,
    onTyping,
    onSend,
    onApplyQuickReply,
    onPickImage,
    onPasteImageFile,
    onRemoveImage,
    onCancelReply,
    onGenerateAiDraft,
    onOpenSchedule,
    onOpenQuickHold,
    onOpenQuickReservation,
    onGenerateInvoice,
    hasActiveReservation,
    onRequestScrollToBottom,
    chatBotActive,
    onToggleGlobalBot,
  } = props;

  const inputRef = useRef<HTMLDivElement | null>(null);
  const [hasText, setHasText] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [emojiCategory, setEmojiCategory] = useState<EmojiCategoryId>('favorites');
  const [favoriteEmojis, setFavoriteEmojis] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('liveChat:favoriteEmojis');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return DEFAULT_FAVORITE_EMOJIS;
  });
  const [quickReplyFilter, setQuickReplyFilter] = useState<string | null>(null);
  const [quickReplyActiveIdx, setQuickReplyActiveIdx] = useState(0);
  // Mode catatan internal (gembok) — per-conversation: reset saat pindah chat agar
  // tidak ada "lock nyangkut" yang membuat balasan ke pasien lain jadi catatan internal.
  const [isInternalMode, setIsInternalMode] = useState(false);

  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);
  const composerWrapperRef = useRef<HTMLDivElement | null>(null);
  const quickReplyRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<any>(null);
  const typingStartTimerRef = useRef<any>(null);
  const isTypingActiveRef = useRef(false);
  const convIdRef = useRef(conversationId);

  const onTextChangeRef = useRef(onTextChange);
  onTextChangeRef.current = onTextChange;
  const onTypingRef = useRef(onTyping);
  onTypingRef.current = onTyping;

  // Lebar kontainer composer menentukan label tombol tampil atau ikon-saja.
  // Breakpoint viewport (sm:) tidak cukup: panel kanan yang digeser bisa
  // membuat pane chat sempit meski viewport tetap lebar.
  const [composerCompact, setComposerCompact] = useState(false);
  useEffect(() => {
    const el = composerWrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setComposerCompact(el.clientWidth < 560);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const emitTextChange = useCallback((text: string) => {
    const isNotEmpty = text.trim().length > 0;
    setHasText((prev) => (prev === isNotEmpty ? prev : isNotEmpty));
    onTextChangeRef.current?.(text, isNotEmpty);
  }, []);

  const setTyping = useCallback((isTyping: boolean) => {
    if (isTypingActiveRef.current === isTyping && isTyping) return;
    isTypingActiveRef.current = isTyping;
    onTypingRef.current?.(isTyping);
  }, []);

  const stopTypingTimers = useCallback(() => {
    if (typingStartTimerRef.current) clearTimeout(typingStartTimerRef.current);
    if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    typingStartTimerRef.current = null;
    typingTimerRef.current = null;
  }, []);

  const scheduleTyping = useCallback((isNotEmpty: boolean) => {
    if (isNotEmpty) {
      if (typingStartTimerRef.current) clearTimeout(typingStartTimerRef.current);
      typingStartTimerRef.current = setTimeout(() => setTyping(true), 500);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => setTyping(false), 3000);
    } else {
      stopTypingTimers();
      setTyping(false);
    }
  }, [setTyping, stopTypingTimers]);

  const readText = useCallback(() => inputRef.current?.innerText || '', []);

  const writeText = useCallback((text: string, notify = true) => {
    if (inputRef.current && inputRef.current.innerText !== text) {
      inputRef.current.innerText = text;
    }
    saveDraft(convIdRef.current, text);
    if (notify) {
      emitTextChange(text);
      scheduleTyping(text.trim().length > 0);
    }
  }, [emitTextChange, scheduleTyping]);

  // Ganti percakapan: hentikan typing lama, muat draf 24 jam milik chat baru.
  useEffect(() => {
    const prevId = convIdRef.current;
    if (prevId !== conversationId) {
      stopTypingTimers();
      isTypingActiveRef.current = false;
      convIdRef.current = conversationId;
    }
    setQuickReplyFilter(null);
    setQuickReplyActiveIdx(0);
    setEmojiPickerOpen(false);
    setToolsMenuOpen(false);
    setIsInternalMode(false); // reset gembok per-conversation (anti inverse-leak)
    const draft = loadDraft(conversationId);
    if (inputRef.current) {
      inputRef.current.innerText = draft;
    }
    emitTextChange(draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => {
    return () => {
      stopTypingTimers();
      onTypingRef.current?.(false);
    };
  }, [stopTypingTimers]);

  // Tutup popover saat klik di luar.
  useEffect(() => {
    const handleDocumentClick = (e: MouseEvent) => {
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(e.target as Node)) {
        setToolsMenuOpen(false);
      }
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) {
        setEmojiPickerOpen(false);
      }
      const target = e.target as Node;
      const insideComposer = composerWrapperRef.current?.contains(target);
      const insideQuickReply = quickReplyRef.current?.contains(target);
      if (!insideComposer && !insideQuickReply) {
        setQuickReplyFilter((prev) => (prev === null ? prev : null));
      }
    };
    document.addEventListener('mousedown', handleDocumentClick);
    document.addEventListener('touchstart', handleDocumentClick as any, { passive: true } as any);
    return () => {
      document.removeEventListener('mousedown', handleDocumentClick);
      document.removeEventListener('touchstart', handleDocumentClick as any);
    };
  }, []);

  useImperativeHandle(ref, () => ({
    setText: (text: string) => {
      writeText(text);
      setTimeout(() => inputRef.current?.focus(), 50);
    },
    clear: () => {
      if (inputRef.current) inputRef.current.innerText = '';
      clearDraft(convIdRef.current);
      setHasText(false);
      onTextChangeRef.current?.('', false);
      stopTypingTimers();
      isTypingActiveRef.current = false;
    },
    focus: () => {
      setTimeout(() => inputRef.current?.focus(), 50);
    },
    closePopovers: () => {
      setEmojiPickerOpen(false);
      setToolsMenuOpen(false);
      setQuickReplyFilter(null);
    },
    getText: () => readText(),
  }), [writeText, readText, stopTypingTimers]);

  const filteredQuickReplies = useMemo(() => {
    if (quickReplyFilter === null) return [];
    const q = quickReplyFilter.toLowerCase();
    if (!q) return quickReplies.slice(0, 8);
    return quickReplies
      .filter((qr) => qr.shortcut.toLowerCase().includes(q) || qr.title.toLowerCase().includes(q))
      .slice(0, 8);
  }, [quickReplies, quickReplyFilter]);

  const showQuickReplyPopover = quickReplyFilter !== null && filteredQuickReplies.length > 0;

  const handleInput = useCallback(() => {
    let text = readText();
    // Auto-switch mode catatan internal bila admin mengetik prefix "/note" / "/notes"
    // (deterministik, tanpa popover quick-reply) lalu bersihkan prefix tersebut.
    const notePrefix = text.match(/^\s*\/(?:notes?)\s+/i);
    if (notePrefix) {
      text = text.slice(notePrefix[0].length);
      if (inputRef.current && inputRef.current.innerText !== text) {
        inputRef.current.innerText = text;
      }
      setIsInternalMode(true);
    }
    saveDraft(convIdRef.current, text);
    const slash = detectSlashToken(text);
    if (slash !== null) {
      setQuickReplyFilter(slash);
      setQuickReplyActiveIdx(0);
    } else {
      setQuickReplyFilter((prev) => (prev === null ? prev : null));
    }
    emitTextChange(text);
    scheduleTyping(text.trim().length > 0);
  }, [readText, emitTextChange, scheduleTyping]);

  const applyQuickReply = useCallback((qr: ComposerQuickReply) => {
    const interpolated = onApplyQuickReply?.(qr) ?? qr.content;
    const current = readText();
    // A-006: Ganti hanya token slash di akhir teks, pertahankan prefix yang sudah diketik sebelumnya
    const match = current.match(/(?:^|\s)\/([a-z0-9_-]*)$/i);
    let nextText = interpolated;
    if (match && typeof match.index === 'number') {
      const slashIndex = current.lastIndexOf('/');
      const prefix = slashIndex >= 0 ? current.slice(0, slashIndex) : '';
      nextText = prefix ? `${prefix}${interpolated}` : interpolated;
    }
    writeText(nextText);
    setQuickReplyFilter(null);
    setQuickReplyActiveIdx(0);
    setTimeout(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        try {
          const range = document.createRange();
          const sel = window.getSelection();
          range.selectNodeContents(el);
          range.collapse(false);
          sel?.removeAllRanges();
          sel?.addRange(range);
        } catch (_) {}
      }
    }, 50);
  }, [onApplyQuickReply, readText, writeText]);

  const insertEmoji = useCallback((emoji: string) => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    setFavoriteEmojis((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 32);
      try {
        localStorage.setItem('liveChat:favoriteEmojis', JSON.stringify(next));
      } catch {}
      return next;
    });
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (el.contains(range.commonAncestorContainer)) {
        range.deleteContents();
        const textNode = document.createTextNode(emoji);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.setEndAfter(textNode);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        el.innerText += emoji;
        const newRange = document.createRange();
        newRange.selectNodeContents(el);
        newRange.collapse(false);
        sel.removeAllRanges();
        sel.addRange(newRange);
      }
    } else {
      el.innerText += emoji;
      if (sel) {
        const newRange = document.createRange();
        newRange.selectNodeContents(el);
        newRange.collapse(false);
        sel.removeAllRanges();
        sel.addRange(newRange);
      }
    }
    handleInput();
  }, [handleInput]);

  const handleSend = useCallback(() => {
    const text = readText().trim();
    if ((!text && !selectedImage) || sending) return;
    stopTypingTimers();
    isTypingActiveRef.current = false;
    onTypingRef.current?.(false);
    // Bersihkan DOM secara menyeluruh (bukan hanya innerText) agar pseudo-class
    // :empty / data-placeholder kembali aktif dan placeholder muncul lagi.
    if (inputRef.current) {
      inputRef.current.innerHTML = '';
      while (inputRef.current.firstChild) {
        inputRef.current.removeChild(inputRef.current.firstChild);
      }
    }
    clearDraft(convIdRef.current);
    setHasText(false);
    onTextChangeRef.current?.('', false);
    setQuickReplyFilter(null);
    setEmojiPickerOpen(false);
    setToolsMenuOpen(false);
    onSend?.(text, isInternalMode);
  }, [readText, selectedImage, sending, stopTypingTimers, onSend, isInternalMode]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Guard IME (Android/iOS/Chinese/Japanese): saat komposisi teks berlangsung,
    // Enter adalah "konfirmasi kandidat", BUKAN kirim. Jangan intersep.
    if ((e.nativeEvent as any)?.isComposing || (e as any).keyCode === 229) return;

    if (showQuickReplyPopover) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setQuickReplyActiveIdx((prev) => (prev + 1) % filteredQuickReplies.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setQuickReplyActiveIdx((prev) => (prev - 1 + filteredQuickReplies.length) % filteredQuickReplies.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const target = filteredQuickReplies[quickReplyActiveIdx];
        if (target) applyQuickReply(target);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setQuickReplyFilter(null);
        return;
      }
    }

    // Enter biasa: biarkan default browser menyisipkan baris baru (newline).
    // Desktop power-user: Ctrl+Enter atau Cmd+Enter untuk kirim cepat.
    // Shift+Enter: default browser (newline) — sama seperti sebelumnya.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSend();
      return;
    }
  }, [showQuickReplyPopover, filteredQuickReplies, quickReplyActiveIdx, applyQuickReply, handleSend]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    // FASE 4: prioritas file gambar (screenshot struk/foto) sebelum teks.
    const imageFile = Array.from(e.clipboardData?.items || [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .find((file): file is File => !!file && file.type.startsWith('image/'));
    if (imageFile && onPasteImageFile) {
      e.preventDefault();
      onPasteImageFile(imageFile);
      return;
    }

    e.preventDefault();
    const plainText = e.clipboardData.getData('text/plain');
    if (!plainText) return;
    document.execCommand('insertText', false, plainText);
    handleInput();
  }, [handleInput, onPasteImageFile]);

  const sendDisabled = sending || (!hasText && !selectedImage);

  return (
    <>
      {replyingTo && (
        <div className="flex items-center justify-between bg-surface px-3 py-2 border-l-4 border-accent rounded-t-xl mb-0 shadow-xs border border-b-0 border-divider animate-fadeIn">
          <div className="flex-1 min-w-0 pr-2">
            <div className="flex items-center space-x-1.5">
              <Reply size={12} className="text-accent shrink-0" />
              <span className="text-[11px] font-bold text-accent truncate">
                Membalas {replyingTo.senderLabel}
              </span>
            </div>
            <p className="text-[11px] text-ink-2 truncate mt-0.5 pl-4">
              {replyingTo.preview}
            </p>
          </div>
          <button
            aria-label="Batal membalas"
            type="button"
            onClick={onCancelReply}
            className="p-1 text-ink-3 hover:text-danger hover:bg-danger-soft rounded-full transition active:scale-90"
            title="Batal membalas"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {selectedImage && (
        <div className="relative inline-block mb-2">
          <img
            src={selectedImage.preview}
            alt="Preview"
            className="w-20 h-20 object-cover rounded-lg border border-divider"
          />
          <button
            onClick={onRemoveImage}
            className="absolute -top-1.5 -right-1.5 p-0.5 bg-danger text-on-solid rounded-full hover:bg-danger-hover transition"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {showQuickReplyPopover && (
        <div ref={quickReplyRef} className="mb-1.5 bg-surface border border-divider rounded-2xl shadow-xl overflow-hidden z-30 max-h-72 flex flex-col animate-fadeIn">
          <div className="px-3 py-1.5 bg-surface-2 border-b border-divider flex items-center justify-between">
            <span className="text-[11px] font-bold text-accent flex items-center gap-1"><Zap size={12} /> Balasan Cepat</span>
            <span className="text-[10px] text-ink-3">{filteredQuickReplies.length} template</span>
          </div>
          <div className="overflow-y-auto flex-1 divide-y divide-divider">
            {filteredQuickReplies.map((qr, idx) => (
              <button
                key={qr.id}
                type="button"
                onClick={() => applyQuickReply(qr)}
                onMouseEnter={() => setQuickReplyActiveIdx(idx)}
                className={`w-full text-left px-3 py-3 sm:py-2 flex items-start gap-2.5 transition cursor-pointer active:scale-[0.99] min-h-[48px] sm:min-h-0 ${idx === quickReplyActiveIdx ? 'bg-accent-soft border-l-4 border-accent' : 'hover:bg-fill-1 border-l-4 border-transparent active:bg-accent-soft'}`}
              >
                <span className={`shrink-0 px-1.5 py-0.5 rounded-md text-[11px] font-mono font-bold border ${idx === quickReplyActiveIdx ? 'bg-accent text-on-solid border-accent' : 'bg-fill-1 text-accent border-accent/30'}`}>/{qr.shortcut}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-[12px] font-bold text-ink truncate flex items-center gap-1.5">
                    {qr.media_type === 'QRIS' ? (
                      <span title="QRIS Resmi Terlampir" className="inline-flex items-center text-accent"><QrCode size={13} /></span>
                    ) : qr.media_type === 'PRICELIST' ? (
                      <span title="Pricelist Resmi Terlampir" className="inline-flex items-center text-accent"><FileText size={13} /></span>
                    ) : qr.image_url || qr.media_type === 'CUSTOM_IMAGE' ? (
                      <span title="Gambar Terlampir" className="inline-flex items-center text-accent"><ImageIcon size={13} /></span>
                    ) : null}
                    {qr.title} {qr.category && <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-fill-1 text-ink-2 border border-divider font-semibold">{qr.category}</span>}
                  </p>
                  <p className="text-[11px] text-ink-2 line-clamp-1 truncate">{qr.content.slice(0, 80).replace(/\n/g, ' ')}</p>
                </div>
              </button>
            ))}
          </div>
          <div className="px-2.5 py-1.5 bg-warning-soft border-t border-warning-line text-[10px] text-warning flex items-center gap-1.5">
            <span className="hidden sm:inline">↑↓ navigasi • Enter/Tab pilih • Esc tutup</span>
            <span className="sm:hidden">Tap untuk pilih • Geser untuk lihat lainnya</span>
          </div>
        </div>
      )}

      {isInternalMode && (
        <div className="flex sm:hidden items-center justify-between bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800/40 px-2.5 py-1 rounded-lg mb-1 animate-fadeIn text-[11px] font-bold text-amber-900 dark:text-amber-200">
          <span className="flex items-center space-x-1.5 min-w-0">
            <Lock size={12} className="text-amber-700 dark:text-warning shrink-0" />
            <span className="truncate">Mode Catatan Internal (Hanya Staf)</span>
          </span>
          <button
            type="button"
            onClick={() => setIsInternalMode(false)}
            className="px-2 py-0.5 rounded bg-amber-200 hover:bg-amber-300 dark:bg-amber-800 dark:hover:bg-amber-700 text-amber-950 dark:text-amber-100 font-bold text-[10px] transition active:scale-95 cursor-pointer shrink-0 ml-2"
            title="Batalkan mode catatan dan kembali ke chat WhatsApp"
            aria-label="Batalkan mode catatan internal"
          >
            Batal (✕)
          </button>
        </div>
      )}

      <div ref={composerWrapperRef} className={`chat-composer-inner flex items-end space-x-1.5 sm:space-x-2 bg-fill-1 py-1 px-1.5 sm:p-1.5 md:p-2 pb-[max(0.35rem,env(safe-area-inset-bottom,0.35rem))] border border-divider w-full mb-0 ${replyingTo ? 'rounded-b-none border-t-0' : 'rounded-t-xl rounded-b-none'} border-b-0`}>
        <div className="relative shrink-0" ref={toolsMenuRef}>
          <button
            type="button"
            onClick={() => setToolsMenuOpen(!toolsMenuOpen)}
            disabled={sending || generatingDraft}
            className={`w-[38px] h-[38px] sm:w-10 sm:h-10 min-w-[38px] min-h-[38px] sm:min-w-[40px] sm:min-h-[40px] p-0 bg-surface border border-divider hover:border-accent disabled:opacity-40 rounded-xl text-xs font-bold transition flex items-center justify-center shadow-xs active:scale-95 shrink-0 touch-manipulation ${
              toolsMenuOpen ? 'bg-accent-soft border-accent text-accent' : 'text-ink-2 hover:text-accent'
            }`}
            title="Fitur & Lampiran (AI Copilot / Gambar)"
            aria-label="Menu Tools & Lampiran"
          >
            {generatingDraft ? (
              <Loader size={17} className="animate-spin text-warning" />
            ) : (
              <Plus size={17} className={`transition-transform duration-200 ${toolsMenuOpen ? 'rotate-45 text-accent' : ''}`} />
            )}
          </button>

          {toolsMenuOpen && (
            <div className="absolute bottom-full left-0 mb-2 w-60 bg-surface border border-divider rounded-2xl shadow-xl p-1.5 z-30 origin-bottom-left animate-modalScaleUp space-y-1">
              {onToggleGlobalBot && typeof chatBotActive === 'boolean' && (
                <button
                  type="button"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    onToggleGlobalBot();
                  }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 min-h-[44px] rounded-xl text-xs font-semibold text-ink hover:bg-fill-1 transition text-left group"
                >
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                      chatBotActive ? 'bg-accent-soft text-accent' : 'bg-danger-soft text-danger'
                    }`}
                  >
                    <Bot size={15} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-[12px] truncate">Chatbot AI: {chatBotActive ? 'ON' : 'OFF'}</p>
                    <p className="text-[10px] text-ink-2 truncate">
                      {chatBotActive ? 'Klik untuk alihkan ke CS manual' : 'Klik untuk aktifkan balas otomatis'}
                    </p>
                  </div>
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${chatBotActive ? 'bg-accent' : 'bg-danger'}`}
                    aria-hidden="true"
                  />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  onGenerateAiDraft?.();
                }}
                disabled={generatingDraft || sending}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-warning-soft/80 hover:text-warning transition text-left group disabled:opacity-50"
              >
                <div className="w-7 h-7 rounded-lg bg-warning-soft/80 text-warning flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <Wand2 size={15} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate flex items-center gap-1">
                    <span>AI Copilot Draft</span>
                    <span className="text-[9px] px-1 py-0.2 bg-warning-soft text-warning rounded font-semibold">AI</span>
                  </p>
                  <p className="text-[10px] text-ink-2 truncate">Saran balasan otomatis bidan</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  onOpenSchedule?.();
                }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-accent-soft hover:text-accent transition text-left group"
              >
                <div className="w-7 h-7 rounded-lg bg-accent-soft text-accent flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <Calendar size={15} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate">Cek Jadwal Harian</p>
                  <p className="text-[10px] text-ink-2 truncate">Lihat kalender & slot kosong</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  onOpenQuickHold?.();
                }}
                disabled={sending}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-warning-soft/80 hover:text-warning transition text-left group disabled:opacity-50"
              >
                <div className="w-7 h-7 rounded-lg bg-warning-soft/80 text-warning flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <Zap size={15} className="fill-current" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate">Tahan Slot (Hold)</p>
                  <p className="text-[10px] text-ink-2 truncate">Kunci tgl & jam negosiasi</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  onOpenQuickReservation?.();
                }}
                disabled={sending}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-success-soft/80 hover:text-accent transition text-left group disabled:opacity-50"
              >
                <div className="w-7 h-7 rounded-lg bg-success-soft/80 text-accent flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <CalendarPlus size={15} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate">Buat Reservasi & Invoice</p>
                  <p className="text-[10px] text-ink-2 truncate">Kunci jadwal & invoice ke chat</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  onGenerateInvoice?.();
                }}
                disabled={sending}
                className={`w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink transition text-left group disabled:opacity-50 ${
                  hasActiveReservation ? 'hover:bg-info-soft/80 hover:text-info' : 'hover:bg-accent-soft hover:text-accent'
                }`}
                title={hasActiveReservation
                  ? 'Salin format invoice dari reservasi yang sudah tercatat di kalender'
                  : 'Belum ada jadwal aktif: akan membuka form reservasi agar invoice tercatat di kalender'}
              >
                <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform ${
                  hasActiveReservation ? 'bg-info-soft/80 text-info' : 'bg-accent-soft text-accent'
                }`}>
                  <Receipt size={15} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate">{hasActiveReservation ? 'Salin Invoice Jadwal' : 'Generate Invoice'}</p>
                  <p className="text-[10px] text-ink-2 truncate">{hasActiveReservation ? 'Dari jadwal aktif tercatat' : 'Belum ada jadwal: buat dulu'}</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  setIsInternalMode(true);
                  inputRef.current?.focus();
                }}
                disabled={sending}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-warning-soft/80 hover:text-warning transition text-left group disabled:opacity-50"
              >
                <div className="w-7 h-7 rounded-lg bg-warning-soft/80 text-warning flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <StickyNote size={15} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate">Catatan Internal (Notes)</p>
                  <p className="text-[10px] text-ink-2 truncate">Catatan khusus staf, tidak dikirim ke WhatsApp</p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  onPickImage?.();
                }}
                disabled={sending}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-ink hover:bg-accent-soft hover:text-accent transition text-left group disabled:opacity-50"
              >
                <div className="w-7 h-7 rounded-lg bg-accent-soft text-accent flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                  <ImagePlus size={15} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-[12px] truncate">Lampirkan Gambar</p>
                  <p className="text-[10px] text-ink-2 truncate">Kirim foto/pricelist (maks 8MB)</p>
                </div>
              </button>
            </div>
          )}
        </div>

        <div className="relative shrink-0 hidden md:block" ref={emojiPickerRef}>
          <button
            type="button"
            onClick={() => setEmojiPickerOpen(!emojiPickerOpen)}
            disabled={sending}
            className={`w-9 h-9 sm:w-10 sm:h-10 min-h-[36px] sm:min-h-[38px] p-0 bg-surface border border-divider hover:border-accent disabled:opacity-40 rounded-xl text-xs font-bold transition flex items-center justify-center shadow-xs active:scale-95 shrink-0 ${
              emojiPickerOpen ? 'bg-accent-soft border-accent text-accent' : 'text-ink-2 hover:text-accent'
            }`}
            title="Pilih Emoticon (Khusus Web)"
            aria-label="Pilih Emoticon"
          >
            <Smile size={18} className={emojiPickerOpen ? 'text-accent' : 'text-ink-2'} />
          </button>

          {emojiPickerOpen && (
            <div className="absolute bottom-full left-0 mb-2 w-80 bg-surface border border-divider rounded-2xl shadow-2xl p-2.5 z-40 animate-fadeIn flex flex-col gap-2 select-none">
              <div className="flex items-center justify-between border-b border-divider pb-1.5 px-0.5">
                <div className="flex items-center space-x-1">
                  {EMOJI_CATEGORIES.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setEmojiCategory(cat.id as EmojiCategoryId)}
                      className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center text-base transition active:scale-95 cursor-pointer ${
                        emojiCategory === cat.id
                          ? 'bg-accent-soft text-accent font-bold shadow-xs scale-105'
                          : 'text-ink-2 hover:bg-fill-1'
                      }`}
                      title={cat.label}
                      aria-label={cat.label}
                    >
                      <span>{cat.icon}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setEmojiPickerOpen(false)}
                  className="text-ink-3 hover:text-ink p-1.5 rounded-lg hover:bg-fill-1 transition"
                  title="Tutup"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="grid grid-cols-8 gap-1 max-h-52 overflow-y-auto p-1 custom-scrollbar">
                {(emojiCategory === 'favorites'
                  ? favoriteEmojis
                  : (EMOJI_CATEGORIES.find((cat) => cat.id === emojiCategory)?.emojis || [])
                ).map((emoji, idx) => (
                  <button
                    key={`${emoji}-${idx}`}
                    type="button"
                    onClick={() => insertEmoji(emoji)}
                    className="w-8 h-8 flex items-center justify-center text-lg rounded-lg hover:bg-fill-1 hover:scale-125 transition-transform active:scale-95 cursor-pointer"
                    title={emoji}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div
          ref={inputRef}
          contentEditable="plaintext-only"
          role="textbox"
          aria-multiline="true"
          tabIndex={0}
          inputMode="text"
          enterKeyHint="enter"
          autoCapitalize="sentences"
          autoCorrect="on"
          spellCheck={true}
          data-placeholder={isInternalMode ? 'Tulis catatan internal...' : 'Tulis balasan...'}
          onFocus={() => {
            // Jangan panggil window.scrollTo: tidak mereset visualViewport iOS
            // dan dapat memicu lompatan saat keyboard beranimasi.
            // Cukup minta daftar pesan scroll ke bawah (container-only).
            onRequestScrollToBottom?.();
          }}
          onPaste={handlePaste}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          className={`chat-contenteditable flex-1 w-full min-w-0 rounded-xl border focus:outline-none text-[16px] sm:text-sm text-ink py-1.5 sm:py-2 px-2.5 sm:px-3 shadow-xs min-h-[38px] max-h-[125px] overflow-y-auto leading-relaxed outline-none ${
            isInternalMode
              ? 'bg-amber-50 border-amber-300 focus:border-amber-400 focus:ring-1 focus:ring-amber-300 dark:bg-amber-950/30 dark:border-amber-700'
              : 'bg-surface border-divider focus:border-accent focus:ring-1 focus:ring-accent'
          }`}
          style={{ fontSize: '16px', wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}
        />
        <button
          type="button"
          onClick={() => setIsInternalMode((v) => !v)}
          disabled={sending}
          className={`hidden sm:flex min-w-[40px] min-h-[40px] sm:min-h-[38px] p-0 sm:py-2.5 rounded-xl text-xs font-bold transition items-center justify-center shadow-xs shrink-0 active:scale-95 touch-manipulation disabled:opacity-40 cursor-pointer ${
            composerCompact ? 'sm:w-[40px]' : 'sm:w-auto sm:px-3 space-x-1.5'
          } ${
            isInternalMode
              ? 'bg-warning hover:bg-warning-hover text-on-solid'
              : 'bg-surface border border-divider hover:border-warning text-ink-2 hover:text-warning'
          }`}
          title={isInternalMode ? 'Mode Catatan Internal AKTIF: tidak dikirim ke WhatsApp' : 'Aktifkan mode catatan internal (hanya staf)'}
          aria-label={isInternalMode ? 'Catatan internal aktif' : 'Mode catatan internal'}
          aria-pressed={isInternalMode}
        >
          {isInternalMode ? <Lock size={15} /> : <LockOpen size={15} />}
          <span className={composerCompact ? 'hidden' : 'hidden sm:inline'}>
            {isInternalMode ? 'Catatan' : 'Internal'}
          </span>
        </button>
        <button
          aria-label="Kirim Balasan"
          onClick={handleSend}
          disabled={sendDisabled}
          className={`w-[38px] h-[38px] min-w-[38px] min-h-[38px] sm:min-w-[40px] sm:min-h-[38px] p-0 sm:py-2.5 bg-accent hover:bg-accent-hover disabled:opacity-40 text-on-solid rounded-xl text-xs font-bold transition flex items-center justify-center shadow-xs shrink-0 active:scale-95 touch-manipulation cursor-pointer ${
            composerCompact ? 'sm:w-[40px]' : 'sm:w-auto sm:px-4 space-x-1.5'
          }`}
          title="Kirim Balasan"
        >
          <Send size={15} />
          <span className={composerCompact ? 'hidden' : 'hidden sm:inline'}>
            {sending ? 'Mengirim...' : 'Kirim'}
          </span>
        </button>
      </div>
    </>
  );
};

export const LiveChatComposer = React.memo(forwardRef<LiveChatComposerHandle, LiveChatComposerProps>(LiveChatComposerInner));
export default LiveChatComposer;
