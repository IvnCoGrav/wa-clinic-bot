/**
 * src/utils/pii-masker.ts
 * Menyensor nomor telepon, nama anak, dan detail alamat pada log audit & console.
 *
 * Kontrak masking:
 * - maskPhoneNumber: untuk log/audit (4 depan + **** + 3 belakang). Tetap dipertahankan.
 * - maskPhoneInText: untuk display staff (prefix + ***** untuk 5 digit terakhir). Sesuai permintaan
 *   enterprise PII — sensor 5 digit terakhir di bubble chat terapis, preservasi separator prefix.
 */

export function maskPhoneNumber(phone?: string | null): string {
  if (!phone || typeof phone !== 'string') return '';
  const clean = phone.replace(/[^0-9]/g, '');
  if (clean.length <= 6) return '***';
  return `${clean.slice(0, 4)}****${clean.slice(-3)}`;
}

/**
 * Menyensor nomor telepon dengan format 4+4 dan mempertahankan suffix :tenantId (dipakai oleh Meta CAPI & audit log).
 * Jika nomor kosong, mengembalikan '(no-phone)'.
 */
export function maskPhoneWithTenantSuffix(phone?: string | null): string {
  if (!phone || !phone.trim()) return '(no-phone)';
  const trimmed = phone.trim();
  if (trimmed.includes(':')) {
    const [p, ...rest] = trimmed.split(':');
    return `${maskPhoneWithTenantSuffix(p)}:${rest.join(':')}`;
  }
  if (trimmed.length <= 4) return '****';
  if (trimmed.length < 8) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

/**
 * maskPhoneInText — sensor 5 digit terakhir nomor HP Indonesia di teks bebas.
 *
 * - Mendeteksi 08xx, +628xx, 628xx, wa.me/xxx, JID @c.us/@s.whatsapp.net/@lid
 * - Validasi: 10-15 digit, prefix 0→8 atau 62→8 (mobile Indonesia)
 * - Tidak menyentuh nominal harga (Rp 150.000), jam (08:00), tahun (2026), koordinat
 * - Preservasi separator prefix, tail diganti ***** (contoh: 0812-3456-7890 → 0812-345*****)
 */
export function maskPhoneInText(text: string): string {
  if (!text || typeof text !== 'string') return text ?? '';
  let out = text;

  // --- Helper: maskir satu segmen nomor (preservasi separator prefix + ***** tail) ---
  const maskSegment = (segment: string): string => {
    // Pisahkan prefix wa.me/
    let prefixLiteral = '';
    let numericPart = segment;
    const waPrefix = segment.match(/^wa\.me\//i);
    if (waPrefix) {
      prefixLiteral = waPrefix[0];
      numericPart = segment.slice(prefixLiteral.length);
    }
    // Pisahkan domain JID @c.us etc
    let domain = '';
    const atIdx = numericPart.indexOf('@');
    if (atIdx !== -1) {
      domain = numericPart.slice(atIdx);
      numericPart = numericPart.slice(0, atIdx);
    }
    // Hapus URL scheme sisa untuk https://wa.me/ — sudah di-handle prefixLiteral, tapi jika ada https://
    // numericPart mungkin diawali // — bersihkan
    numericPart = numericPart.replace(/^\/+/, '');

    const digitsOnly = numericPart.replace(/\D/g, '');
    if (digitsOnly.length < 10 || digitsOnly.length > 15) return segment;
    // Validasi prefix Indonesia: 0→8 atau 62→8
    if (digitsOnly.startsWith('0')) {
      if (digitsOnly[1] !== '8') return segment;
    } else if (digitsOnly.startsWith('62')) {
      if (digitsOnly[2] !== '8') return segment;
    } else {
      return segment;
    }

    const keepDigits = digitsOnly.length - 5;
    let digitCount = 0;
    let prefixStr = '';
    let plusIncluded = false;
    for (let i = 0; i < numericPart.length; i++) {
      const ch = numericPart[i];
      if (ch === '+' && digitCount === 0 && !plusIncluded) {
        if (digitCount < keepDigits || keepDigits === 0) {
          prefixStr += ch;
          plusIncluded = true;
        }
        continue;
      }
      if (/\d/.test(ch)) {
        digitCount++;
        if (digitCount <= keepDigits) {
          prefixStr += ch;
        } else {
          break;
        }
      } else {
        // separator (space, dash, dot, paren)
        if (digitCount < keepDigits) {
          prefixStr += ch;
        } else if (digitCount === keepDigits) {
          // jangan sertakan separator trailing setelah digit terakhir yang dipertahankan
          continue;
        }
      }
    }
    // Jika plus belum termasuk tapi numericPart diawali +, pastikan prefixStr diawali +
    if (numericPart.trim().startsWith('+') && !prefixStr.startsWith('+')) {
      prefixStr = '+' + prefixStr;
    }
    return prefixLiteral + prefixStr + '*****' + domain;
  };

  // 1) JID: 628xxx@c.us / @s.whatsapp.net / @lid (bisa dengan +)
  out = out.replace(/\+?\d[\d\s\-\.\(\)]*\d@(?:c\.us|s\.whatsapp\.net|lid)/gi, (m) => {
    const masked = maskSegment(m);
    // maskSegment untuk JID mengembalikan ***** + domain; pastikan tidak double-mask jika tidak valid
    return masked;
  });

  // 2) wa.me links — termasuk https://wa.me/...
  out = out.replace(/(?:https?:\/\/)?wa\.me\/\+?[\d\s\-\.\(\)]{7,}\d/gi, (m) => {
    // Untuk wa.me, maskSegment perlu handle prefixLiteral wa.me/
    // Ekstrak bagian wa.me/xxx saja untuk masking, preservasi scheme jika ada
    const schemeMatch = m.match(/^(https?:\/\/)/i);
    const scheme = schemeMatch ? schemeMatch[1] : '';
    const rest = scheme ? m.slice(scheme.length) : m;
    const maskedRest = maskSegment(rest);
    return scheme + maskedRest;
  });

  // 3) Generic Indonesian phones: +62 / 62 / 0 prefix
  // Pola menangkap nomor dengan separator spasi/dash/dot/parens minimal 10 digit total
  out = out.replace(/(?:\+62|62|0)[\d\s\-\.\(\)]{7,}\d/g, (m) => {
    // Validasi digit count sebelum maskir (hindari harga/jam)
    const digits = m.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) return m;
    if (digits.startsWith('0') && digits[1] !== '8') return m;
    if (digits.startsWith('62') && digits[2] !== '8') return m;
    if (!digits.startsWith('0') && !digits.startsWith('62')) return m;
    return maskSegment(m);
  });

  return out;
}

/**
 * sanitizePayloadRawForStaff — allowlist deterministik payload_raw untuk terapis.
 * Hanya field visual aman yang dipertahankan; JID teknis (from/to/author/_data/key/participant)
 * dan blob biner dihapus. Field yang mengandung nomor HP di-mask via maskPhoneInText.
 *
 * `opts.maskPhone` (default true): bila false (mis. CS/SPV/admin), nomor HP TIDAK
 * disensor — namun allowlist & strip JID tetap dijalankan (keamanan metadata).
 */
export function sanitizePayloadRawForStaff(payloadRaw: any, opts?: { maskPhone?: boolean }): any {
  if (!payloadRaw || typeof payloadRaw !== 'object' || Array.isArray(payloadRaw)) return payloadRaw;
  const maskPhone = opts?.maskPhone !== false;
  const mask = (s: string): string => (maskPhone ? maskPhoneInText(s) : s);
  const allowed: any = {};

  // Media
  if (payloadRaw.media && typeof payloadRaw.media === 'object' && !Array.isArray(payloadRaw.media)) {
    const m: any = payloadRaw.media;
    const filtered: any = {};
    if (m.url !== undefined) filtered.url = m.url;
    if (m.hdUrl !== undefined) filtered.hdUrl = m.hdUrl;
    if (m.thumbUrl !== undefined) filtered.thumbUrl = m.thumbUrl;
    if (m.mimeType !== undefined) filtered.mimeType = m.mimeType;
    if (m.fileName !== undefined) filtered.fileName = typeof m.fileName === 'string' ? mask(m.fileName) : m.fileName;
    if (m.caption !== undefined) filtered.caption = typeof m.caption === 'string' ? mask(m.caption) : m.caption;
    if (m.fileSize !== undefined) filtered.fileSize = m.fileSize;
    // Metadata audio/voice note (non-sensitif) agar pemutar terapis tahu ini PTT.
    if (m.isPtt !== undefined) filtered.isPtt = !!m.isPtt;
    if (m.isSticker !== undefined) filtered.isSticker = !!m.isSticker;
    if (Object.keys(filtered).length) allowed.media = filtered;
  }

  // Location — promosikan dari berbagai sumber (_data.message.locationMessage etc)
  const locCandidate =
    payloadRaw.location ||
    payloadRaw._data?.message?.locationMessage ||
    payloadRaw._data?.message?.liveLocationMessage ||
    payloadRaw.message?.locationMessage ||
    payloadRaw.message?.liveLocationMessage ||
    payloadRaw._data?.location;
  if (locCandidate && typeof locCandidate === 'object') {
    const latRaw = (locCandidate as any).degreesLatitude ?? (locCandidate as any).latitude ?? (locCandidate as any).lat;
    const lngRaw = (locCandidate as any).degreesLongitude ?? (locCandidate as any).longitude ?? (locCandidate as any).lng;
    if (typeof latRaw === 'number' && typeof lngRaw === 'number' && !(latRaw === 0 && lngRaw === 0) && !isNaN(latRaw) && !isNaN(lngRaw)) {
      // Keputusan bisnis D6 (2026-12-23): koordinat TIDAK dibulatkan — bidan butuh pin 100% akurat untuk navigasi.
      // Masking PII non-lokasi (nomor HP, nama, maskAddress) tetap berlaku.
      const lat = latRaw;
      const lng = lngRaw;
      const locFiltered: any = {
        latitude: lat,
        longitude: lng,
        lat,
        lng,
        degreesLatitude: lat,
        degreesLongitude: lng,
      };
      if ((locCandidate as any).isLive !== undefined) locFiltered.isLive = !!(locCandidate as any).isLive;
      else if (payloadRaw._data?.message?.liveLocationMessage || payloadRaw.message?.liveLocationMessage) locFiltered.isLive = true;
      if (typeof (locCandidate as any).address === 'string') locFiltered.address = maskAddress(mask((locCandidate as any).address));
      else if ((locCandidate as any).address) locFiltered.address = (locCandidate as any).address;
      if (typeof (locCandidate as any).name === 'string') locFiltered.name = mask((locCandidate as any).name);
      else if ((locCandidate as any).name) locFiltered.name = (locCandidate as any).name;
      if ((locCandidate as any).url) locFiltered.url = (locCandidate as any).url;
      allowed.location = locFiltered;
    }
  }

  // Contact
  const contactSrc = payloadRaw.contact;
  if (contactSrc && typeof contactSrc === 'object' && !Array.isArray(contactSrc)) {
    const c: any = contactSrc;
    const filtered: any = {};
    if (c.name) filtered.name = c.name;
    if (c.displayName) filtered.displayName = c.displayName;
    if (c.display_name) filtered.display_name = c.display_name;
    if (c.phone) filtered.phone = mask(String(c.phone));
    if (c.phoneNumber) filtered.phoneNumber = mask(String(c.phoneNumber));
    if (c.phone_number) filtered.phone_number = mask(String(c.phone_number));
    // Pertahankan displayName fallback
    if (!filtered.name && filtered.displayName) filtered.name = filtered.displayName;
    if (Object.keys(filtered).length) allowed.contact = filtered;
  }

  // Quoted message — berbagai alias
  const qRaw =
    payloadRaw.quoted_message ||
    payloadRaw.quotedMessage ||
    payloadRaw.quoted ||
    payloadRaw.reply_to_message ||
    payloadRaw.quotedMsg ||
    payloadRaw._data?.quotedMsg;
  if (qRaw && typeof qRaw === 'object' && !Array.isArray(qRaw)) {
    const q: any = qRaw;
    const filtered: any = {};
    if (q.id) filtered.id = q.id;
    if (q.wa_message_id) filtered.wa_message_id = q.wa_message_id;
    if (q.waMessageId) filtered.waMessageId = q.waMessageId;
    if (q.sender_name) filtered.sender_name = mask(String(q.sender_name));
    if (q.senderName) filtered.senderName = mask(String(q.senderName));
    if (q.sender_type) filtered.sender_type = q.sender_type;
    if (q.senderType) filtered.senderType = q.senderType;
    if (q.direction) filtered.direction = q.direction;
    if (q.content) filtered.content = mask(String(q.content));
    else if (q.text) filtered.content = mask(String(q.text));
    if (q.text && !filtered.content) filtered.text = mask(String(q.text));
    if (q.caption) filtered.caption = mask(String(q.caption));
    if (q.media && typeof q.media === 'object') {
      const mq: any = q.media;
      const mf: any = {};
      if (mq.url) mf.url = mq.url;
      if (mq.hdUrl) mf.hdUrl = mq.hdUrl;
      if (mq.thumbUrl) mf.thumbUrl = mq.thumbUrl;
      if (mq.mimeType) mf.mimeType = mq.mimeType;
      if (mq.caption) mf.caption = mask(String(mq.caption));
      if (Object.keys(mf).length) filtered.media = mf;
    }
    if (Object.keys(filtered).length) allowed.quoted_message = filtered;
  }

  // Type flags
  if (payloadRaw.type !== undefined) allowed.type = payloadRaw.type;
  if (payloadRaw.canonicalType !== undefined) allowed.canonicalType = payloadRaw.canonicalType;
  if (payloadRaw.isPtt !== undefined) allowed.isPtt = payloadRaw.isPtt;
  if (payloadRaw.is_revoked !== undefined) allowed.is_revoked = payloadRaw.is_revoked;
  if (payloadRaw.is_edited !== undefined) allowed.is_edited = payloadRaw.is_edited;
  if (payloadRaw.isRevoked !== undefined) allowed.isRevoked = payloadRaw.isRevoked;
  if (payloadRaw.isEdited !== undefined) allowed.isEdited = payloadRaw.isEdited;
  if (payloadRaw.edited_at !== undefined) allowed.edited_at = payloadRaw.edited_at;
  if (payloadRaw.editedAt !== undefined) allowed.editedAt = payloadRaw.editedAt;

  // Audio/voice/ptt/video/document — hanya URL & mime, tanpa JID
  if (payloadRaw.audio && typeof payloadRaw.audio === 'object') allowed.audio = { url: (payloadRaw.audio as any).url };
  if (payloadRaw.voice && typeof payloadRaw.voice === 'object') allowed.voice = { url: (payloadRaw.voice as any).url };
  if (payloadRaw.ptt && typeof payloadRaw.ptt === 'object') allowed.ptt = { url: (payloadRaw.ptt as any).url };
  if (payloadRaw.video && typeof payloadRaw.video === 'object') {
    const v: any = payloadRaw.video;
    allowed.video = { url: v.url, caption: v.caption ? mask(String(v.caption)) : v.caption, mimeType: v.mimeType };
    Object.keys(allowed.video).forEach((k) => (allowed.video as any)[k] === undefined && delete (allowed.video as any)[k]);
  }
  if (payloadRaw.document && typeof payloadRaw.document === 'object') {
    const d: any = payloadRaw.document;
    allowed.document = { url: d.url, fileName: d.fileName ? mask(String(d.fileName)) : d.fileName, mimeType: d.mimeType, fileSize: d.fileSize };
    Object.keys(allowed.document).forEach((k) => (allowed.document as any)[k] === undefined && delete (allowed.document as any)[k]);
  }
  // Caption top-level
  if (typeof payloadRaw.caption === 'string') allowed.caption = mask(payloadRaw.caption);

  // Reactions — strip actorId yang mengandung @
  if (Array.isArray(payloadRaw.reactions)) {
    allowed.reactions = (payloadRaw.reactions as any[]).map((r: any) => {
      if (!r || typeof r !== 'object') return null;
      const fr: any = { emoji: r.emoji };
      if (r.fromMe !== undefined) fr.fromMe = r.fromMe;
      if (r.senderName) fr.senderName = mask(String(r.senderName));
      if (r.createdAt) fr.createdAt = r.createdAt;
      if (r.created_at) fr.created_at = r.created_at;
      return fr;
    }).filter(Boolean);
  }

  return allowed;
}

/**
 * sanitizeMessageForStaff — sanitasi satu row message DB untuk response terapis.
 * - content, sender_name, media.caption, contact, location, quoted_message di-mask
 * - payload_raw di-filter via allowlist sanitizePayloadRawForStaff
 *
 * `opts.maskPhone` (default true): bila false (CS/SPV/admin), nomor HP TIDAK disensor
 * — allowlist & strip JID tetap dijalankan.
 */
export function sanitizeMessageForStaff(msg: any, opts?: { maskPhone?: boolean }): any {
  if (!msg || typeof msg !== 'object') return msg;
  const maskPhone = opts?.maskPhone !== false;
  const mask = (s: string): string => (maskPhone ? maskPhoneInText(s) : s);
  const clone: any = { ...msg };

  if (typeof clone.content === 'string' && clone.content) {
    clone.content = mask(clone.content);
  }
  if (typeof clone.sender_name === 'string' && clone.sender_name) {
    clone.sender_name = mask(clone.sender_name);
  }
  if (typeof clone.senderName === 'string' && clone.senderName) {
    clone.senderName = mask(clone.senderName);
  }

  if (clone.media && typeof clone.media === 'object' && !Array.isArray(clone.media)) {
    const m = { ...clone.media };
    if (typeof m.caption === 'string' && m.caption) m.caption = mask(m.caption);
    if (typeof m.fileName === 'string' && m.fileName) m.fileName = mask(m.fileName);
    clone.media = m;
  }

  if (clone.contact && typeof clone.contact === 'object' && !Array.isArray(clone.contact)) {
    const c = { ...clone.contact };
    if (c.phone) c.phone = mask(String(c.phone));
    if (c.phoneNumber) c.phoneNumber = mask(String(c.phoneNumber));
    if (c.phone_number) c.phone_number = mask(String(c.phone_number));
    clone.contact = c;
  }

  if (clone.location && typeof clone.location === 'object' && !Array.isArray(clone.location)) {
    const l = { ...clone.location };
    if (typeof l.address === 'string' && l.address) l.address = mask(l.address);
    if (typeof l.name === 'string' && l.name) l.name = mask(l.name);
    clone.location = l;
  }

  // quoted_message di top-level (bukan payload_raw)
  const qTop = clone.quoted_message || (clone as any).quotedMessage;
  if (qTop && typeof qTop === 'object' && !Array.isArray(qTop)) {
    const q = { ...qTop };
    if (typeof q.content === 'string' && q.content) q.content = mask(q.content);
    if (typeof q.text === 'string' && q.text) q.text = mask(q.text);
    if (typeof q.caption === 'string' && q.caption) q.caption = mask(q.caption);
    if (typeof q.sender_name === 'string' && q.sender_name) q.sender_name = mask(q.sender_name);
    if (typeof q.senderName === 'string' && q.senderName) q.senderName = mask(q.senderName);
    if (q.media && typeof q.media === 'object' && typeof q.media.caption === 'string') {
      q.media = { ...q.media, caption: mask(q.media.caption) };
    }
    clone.quoted_message = q;
    if ((clone as any).quotedMessage) (clone as any).quotedMessage = q;
  }

  // payload_raw / payloadRaw — filter allowlist
  if (clone.payload_raw && typeof clone.payload_raw === 'object' && !Array.isArray(clone.payload_raw)) {
    clone.payload_raw = sanitizePayloadRawForStaff(clone.payload_raw, opts);
  }
  if ((clone as any).payloadRaw && typeof (clone as any).payloadRaw === 'object' && !Array.isArray((clone as any).payloadRaw)) {
    (clone as any).payloadRaw = sanitizePayloadRawForStaff((clone as any).payloadRaw, opts);
  }
  // snake_case alias payloadRaw di beberapa path
  if ((clone as any).payload_raw !== undefined && clone.payload_raw === undefined) {
    // sudah handled
  }

  return clone;
}

/**
 * sanitizeStaffHubPayload — sanitasi payload event LiveChatHub sebelum SSE ke terapis.
 * Menangani dua bentuk payload: message.created (berisi content/media/location/contact)
 * dan message.updated (berisi content parsial + messageId/waMessageId yang bisa mengandung JID).
 *
 * `opts.maskPhone` (default true): bila false (CS/SPV/admin), nomor HP TIDAK disensor.
 */
export function sanitizeStaffHubPayload(payload: any, eventType?: string, opts?: { maskPhone?: boolean }): any {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const maskPhone = opts?.maskPhone !== false;
  const mask = (s: string): string => (maskPhone ? maskPhoneInText(s) : s);
  const clone: any = { ...payload };

  // Common: message.created atau payload yang membawa content
  if (eventType === 'message.created' || eventType === 'message.updated' || clone.content !== undefined || clone.senderName !== undefined) {
    if (typeof clone.content === 'string' && clone.content) clone.content = mask(clone.content);
    if (typeof clone.senderName === 'string' && clone.senderName) clone.senderName = mask(clone.senderName);
    if (typeof clone.sender_name === 'string' && clone.sender_name) clone.sender_name = mask(clone.sender_name);
    if (typeof clone.messageId === 'string' && clone.messageId) clone.messageId = mask(clone.messageId);
    if (typeof clone.waMessageId === 'string' && clone.waMessageId) clone.waMessageId = mask(clone.waMessageId);
    if (typeof clone.wa_message_id === 'string' && clone.wa_message_id) clone.wa_message_id = mask(clone.wa_message_id);
    if (typeof clone.id === 'string' && clone.id.includes('@')) clone.id = mask(clone.id);

    if (clone.media && typeof clone.media === 'object' && typeof clone.media.caption === 'string') {
      clone.media = { ...clone.media, caption: mask(clone.media.caption) };
    }
    if (clone.contact && typeof clone.contact === 'object') {
      const c = { ...clone.contact };
      if (c.phone) c.phone = mask(String(c.phone));
      if (c.phoneNumber) c.phoneNumber = mask(String(c.phoneNumber));
      clone.contact = c;
    }
    if (clone.location && typeof clone.location === 'object') {
      const l = { ...clone.location };
      if (typeof l.address === 'string') l.address = mask(l.address);
      if (typeof l.name === 'string') l.name = mask(l.name);
      clone.location = l;
    }
    const qHub = clone.quoted_message || clone.quotedMessage;
    if (qHub && typeof qHub === 'object') {
      const q = { ...qHub };
      if (typeof q.content === 'string') q.content = mask(q.content);
      if (typeof q.text === 'string') q.text = mask(q.text);
      if (typeof q.sender_name === 'string') q.sender_name = mask(q.sender_name);
      if (typeof q.senderName === 'string') q.senderName = mask(q.senderName);
      clone.quoted_message = q;
      if (clone.quotedMessage) clone.quotedMessage = q;
    }
    if (clone.payloadRaw && typeof clone.payloadRaw === 'object') clone.payloadRaw = sanitizePayloadRawForStaff(clone.payloadRaw, opts);
    if (clone.payload_raw && typeof clone.payload_raw === 'object') clone.payload_raw = sanitizePayloadRawForStaff(clone.payload_raw, opts);
    if (clone.payload && typeof clone.payload === 'object' && clone.payloadRaw === undefined && clone.payload_raw === undefined) {
      // fallback: jika payload membawa nested payload
      clone.payload = sanitizePayloadRawForStaff(clone.payload, opts);
    }
  }

  // message.status_updated membawa waMessageId berformat JID (nomor pelanggan).
  if (eventType === 'message.status_updated') {
    for (const key of ['waMessageId', 'wa_message_id', 'messageId']) {
      if (typeof clone[key] === 'string' && clone[key]) clone[key] = mask(clone[key]);
    }
  }

  // message.updated sering membawa conversationId + content parsial — content sudah di-mask di atas
  // conversation.updated tidak mengandung PII chat, tidak perlu maskir tambahan

  return clone;
}

export function maskAddress(address?: string | null): string {
  if (!address || typeof address !== 'string') return '';
  // Sensor angka nomor rumah, blok, RT/RW
  return address
    .replace(/\b(no\.?\s*\d+|rt\s*\d+|rw\s*\d+|blok\s*[a-z0-9]+)\b/gi, '***')
    .replace(/\b(\d{1,4})\b/g, '***');
}

export function maskToolArgsForLogging(toolName: string, args: Record<string, any>): Record<string, any> {
  if (!args || typeof args !== 'object') return {};
  const masked = { ...args };

  if (masked.streetDetail) masked.streetDetail = maskAddress(masked.streetDetail);
  if (masked.locationText) masked.locationText = maskAddress(masked.locationText);
  if (masked.customerName) masked.customerName = `${String(masked.customerName).slice(0, 2)}***`;
  if (masked.childName) masked.childName = `${String(masked.childName).slice(0, 1)}***`;
  if (masked.phone) masked.phone = maskPhoneNumber(masked.phone);
  if (masked.notes) masked.notes = '[CATATAN DISENSOR]';
  if (masked.children && Array.isArray(masked.children)) {
    masked.children = masked.children.map((c: any) => ({
      ...c,
      name: c.name ? `${String(c.name).slice(0, 1)}***` : undefined,
    }));
  }

  return masked;
}
