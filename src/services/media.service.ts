import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { prisma } from '../db/client';
import { DEFAULT_TENANT_ID } from '../config/tenant';
import { DEFAULT_BRAND_IDENTITY } from '../config/brand';
import { resolveExtForSave, detectKindFromMagic } from '../utils/media-kind';
import { assertValidTenantId } from '../utils/tenant-id';
import { assertInboundMediaBudget } from '../utils/media-limits';
import { logBestEffortError } from '../utils/safe-catch';

/**
 * Escape XML standar untuk teks yang disuntik ke SVG watermark.
 * Karakter kontrol ASCII non-cetak dibuang; sisanya di-escape (&amp; dkk)
 * agar teks patokan asli tetap terbaca dan parser librsvg/Sharp tidak rusak.
 */
export function escapeXml(text: string): string {
  return (text || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Buang karakter kontrol saja (tanpa merusak &<>"') untuk input watermark. */
function stripControlChars(text: string): string {
  return (text || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

/** Brand watermark DB-driven: fallback = default tenant, bukan literal basi. */
export function resolveWatermarkBrand(brandName?: string | null): string {
  const clean = stripControlChars(brandName || '');
  return clean || DEFAULT_BRAND_IDENTITY.businessName;
}

/** Honorific sapaan customer DB-driven (mis. "Bunda"/"Bund"). */
export function resolveCustomerHonorific(honorific?: string | null): string {
  const clean = stripControlChars(honorific || '');
  return clean || DEFAULT_BRAND_IDENTITY.addressTermForCustomer;
}

/**
 * Patch referensi media pada payload pesan TANPA operasi JSON Prisma.
 *
 * Prisma 5 hanya mendukung penulisan UTUH nilai Json pada `data` — `path`/`set`/
 * `unset` bukan operasi update (hanya untuk filter). Memakainya di `data` akan
 * menimpa seluruh objek. Karena itu perubahan dilakukan read-modify-write:
 * baca payload, ubah `media` di memori, tulis kembali utuh.
 */
export function patchMediaRefs(
  payload: any,
  hdRelUrl: string,
  thumbRelUrl: string | null
): { changed: boolean; next: any } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { changed: false, next: payload };
  }
  const media = (payload as any).media;
  if (!media || typeof media !== 'object' || Array.isArray(media)) {
    return { changed: false, next: payload };
  }

  const nextMedia: any = { ...media };
  let changed = false;

  if (nextMedia.hdUrl === hdRelUrl) {
    delete nextMedia.hdUrl;
    changed = true;
  }
  if (nextMedia.url === hdRelUrl) {
    if (thumbRelUrl) nextMedia.url = thumbRelUrl;
    else delete nextMedia.url;
    changed = true;
  }
  if (!changed) return { changed: false, next: payload };

  // Pertahankan pratinjau: bila `url` kosong, promosikan thumbUrl.
  if (nextMedia.url === undefined && nextMedia.thumbUrl) {
    nextMedia.url = nextMedia.thumbUrl;
  }

  // Tidak ada satu pun URL tersisa (mis. video/audio tanpa thumb) → buang `media`
  // agar UI tidak merender elemen gambar kosong.
  if (!nextMedia.url && !nextMedia.hdUrl && !nextMedia.thumbUrl) {
    const { media: _dropped, ...rest } = payload as Record<string, any>;
    return { changed: true, next: rest };
  }

  return { changed: true, next: { ...payload, media: nextMedia } };
}

function truncateForBanner(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return '...'.slice(0, Math.max(0, maxChars));
  return text.slice(0, maxChars - 3) + '...';
}

/**
 * Builder SVG murni (deterministik, tanpa Sharp) — seam uji anti-overlap.
 * Judul kiri ditrunkasi proporsional terhadap lebar brand kanan + textLength
 * sebagai pagu keras agar tidak pernah bertabrakan.
 */
export function buildGpsBadgeSvg(
  width: number,
  height: number,
  parts: { latLngText: string; subText: string; brand: string }
): { svg: string; title: string; sub: string; brand: string } {
  const brand = truncateForBanner(stripControlChars(parts.brand) || DEFAULT_BRAND_IDENTITY.businessName, 40);
  const brandWidthPx = Math.min(width - 60, brand.length * 7 + 24);
  const maxTitlePx = Math.max(60, width - 30 - 15 - brandWidthPx - 12);
  const maxTitleChars = Math.max(10, Math.floor(maxTitlePx / 7));
  const title = truncateForBanner(stripControlChars(parts.latLngText), maxTitleChars);
  const maxSubChars = Math.max(10, Math.floor((width - 60) / 5.5));
  const sub = truncateForBanner(stripControlChars(parts.subText), maxSubChars);
  const bannerHeight = 58;
  const bannerY = height - bannerHeight;
  const svg = `
        <svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
          <style>
            .title { font-family: 'DejaVu Sans', 'Liberation Sans', Arial, sans-serif; font-size: 13px; font-weight: bold; fill: #ffffff; }
            .sub { font-family: 'DejaVu Sans', 'Liberation Sans', Arial, sans-serif; font-size: 11px; fill: #cbd5e1; }
            .brand { font-family: 'DejaVu Sans', 'Liberation Sans', Arial, sans-serif; font-size: 11px; font-weight: bold; fill: #2dd4bf; }
          </style>
          <rect x="0" y="${bannerY}" width="${width}" height="${bannerHeight}" fill="#0f172a" fill-opacity="0.88"/>
          <rect x="0" y="${bannerY}" width="${width}" height="3" fill="#00a884"/>
          <circle cx="18" cy="${bannerY + 20}" r="5" fill="#22c55e" />
          <text x="30" y="${bannerY + 24}" class="title" textLength="${maxTitlePx}" lengthAdjust="spacingAndGlyphs">${escapeXml(title)}</text>
          <text x="${width - 15}" y="${bannerY + 24}" text-anchor="end" class="brand">${escapeXml(brand)}</text>
          <text x="30" y="${bannerY + 45}" class="sub">${escapeXml(sub)}</text>
        </svg>
      `;
  return { svg, title, sub, brand };
}

// Root penyimpanan media lokal. Folder sudah digitignore (storage/).
const MEDIA_ROOT = path.join(process.cwd(), 'storage', 'media');

// Mime type gambar yang diizinkan untuk dikirim/ditampilkan Live Chat.
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const MAX_OUTBOUND_BYTES = 8 * 1024 * 1024; // 8 MB
export { MAX_INBOUND_MEDIA_BYTES, MAX_INBOUND_DOCUMENT_BYTES, MAX_INBOUND_BYTES } from '../utils/media-limits';
const DEFAULT_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GB default per tenant
const HIGH_WATERMARK_RATIO = 0.85; // 85% pemicu auto-pruning
const LOW_WATERMARK_RATIO = 0.65;  // 65% target storage pasca-pruning
const DEFAULT_MESSAGE_RETENTION_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SavedMedia {
  scope: 'outbound' | 'inbound';
  tenantId: string;
  hdPath: string; // absolute path file HD di storage (untuk pengiriman WAHA)
  hdUrl: string; // relative URL publik/dashboard utk file HD
  thumbUrl: string | null; // relative URL thumbnail low-res (utk tampilan)
}

/** Folder khusus bukti pembayaran — TERPISAH dari media chat agar tidak ikut prune/retensi. */
const PAYMENT_PROOF_FOLDER = 'payment-proofs';

function paymentProofDir(tenantId: string): string {
  const safeTenantId = assertValidTenantId(tenantId);
  const dir = path.join(MEDIA_ROOT, PAYMENT_PROOF_FOLDER, safeTenantId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function toPaymentProofUrl(tenantId: string, filename: string): string {
  return `/media/${PAYMENT_PROOF_FOLDER}/${assertValidTenantId(tenantId)}/${filename}`;
}

function scopeDir(scope: 'outbound' | 'inbound', tenantId: string): string {
  const safeTenantId = assertValidTenantId(tenantId);
  const dir = path.join(MEDIA_ROOT, scope, safeTenantId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function toRelativeUrl(scope: 'outbound' | 'inbound', tenantId: string, filename: string): string {
  return `/media/${scope}/${assertValidTenantId(tenantId)}/${filename}`;
}

/**
 * Basis direktori baca/prune untuk tenant. Tidak membuat direktori; memastikan
 * hasil resolve tetap di bawah MEDIA_ROOT (anti traversal).
 */
function tenantMediaBase(scope: 'outbound' | 'inbound', tenantId: string): string {
  const safeTenantId = assertValidTenantId(tenantId);
  const resolvedRoot = path.resolve(MEDIA_ROOT);
  const resolved = path.resolve(path.join(MEDIA_ROOT, scope, safeTenantId));
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Invalid tenant media path');
  }
  return resolved;
}

// Konvensi penamaan: HD `{stem}.jpg` → thumb `{stem}_thumb.jpg`.
function withThumbName(filename: string): string {
  return filename.replace(/(\.\w+)$/, '_thumb$1');
}

function isThumbName(filename: string): boolean {
  return /_thumb\.\w+$/.test(filename);
}

export const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif)$/i;

export type EnsureThumbResult =
  | { status: 'thumb'; thumbRel: string }
  | { status: 'not-image' }
  | { status: 'corrupt-image' }
  | { status: 'engine-unavailable' };

/**
 * Hasil pembuatan blur thumb dengan alasan kegagalan terklasifikasi:
 * - 'invalid': header gambar tak terbaca / tanpa dimensi → benar-benar korup
 *   atau bukan gambar (aman dibersihkan).
 * - 'engine': gambar valid (header lolos) namun encode gagal, atau modul
 *   sharp/libvips tak termuat → gangguan mesin (HD WAJIB dipertahankan).
 */
export type BlurThumbResult =
  | { ok: true; data: Buffer; mimeType: string }
  | { ok: false; reason: 'invalid' | 'engine'; message: string };

/**
 * MediaService: simpan & bersihkan gambar Live Chat.
 * - Outbound: admin kirim gambar → storage/media/outbound/<tenantId>/ (folder publik,
 *   dibutuhkan Meta/WABA & WAHA utk mengambil file).
 * - Inbound: gambar customer → storage/media/inbound/<tenantId>/ (folder privat,
 *   hanya bisa diakses dashboard via cookie admin session).
 * - Retensi berjenjang per-tenant:
 *   1) media_retention_days (default 30): file HD dihapus, diganti blur thumb (~10KB)
 *      yang dipertahankan supaya pratinjau history tidak rusak. Gambar pricelist
 *      (tenants.pricelist_image_url) dikecualikan — permanen.
 *   2) message_retention_days (default 120): record pesan (teks chat) dihapus beserta
 *      file media yang yatim. Customer & conversation (data CRM) tetap dipertahankan.
 * - Kuota: media_quota_bytes (default 200 MB/tenant) dihitung outbound + inbound.
 */
export class MediaService {
  /**
   * Menyimpan gambar outbound (HD + thumbnail) yang diupload admin.
   * imageB64 dan thumbB64 berupa data URI atau raw base64.
   * Bila thumbB64 tidak diberikan, blur thumbnail dibuat server-side via sharp.
   */
  public async saveOutboundMedia(params: {
    tenantId: string;
    imageB64: string;
    thumbB64?: string;
    mimeType?: string;
    fileName?: string;
  }): Promise<SavedMedia> {
    const { tenantId, imageB64, thumbB64, mimeType } = params;
    const mime = mimeType && ALLOWED_MIME.has(mimeType) ? mimeType : 'image/jpeg';
    const hdBuf = this.decodeBase64(imageB64);
    const ext = resolveExtForSave(mime, hdBuf);
    if (hdBuf.length > MAX_OUTBOUND_BYTES) {
      throw new Error(`Gambar terlalu besar (maks ${MAX_OUTBOUND_BYTES / (1024 * 1024)} MB).`);
    }
    await this.enforceQuota(tenantId, hdBuf.length);

    const dir = scopeDir('outbound', tenantId);
    const stem = randomUUID().replace(/-/g, '');
    const hdFile = `${stem}.${ext}`;
    const hdPath = path.join(dir, hdFile);
    fs.writeFileSync(hdPath, hdBuf);

    let thumbUrl: string | null = null;
    if (thumbB64) {
      const thumbFile = `${stem}_thumb.${ext}`;
      try {
        fs.writeFileSync(path.join(dir, thumbFile), this.decodeBase64(thumbB64));
        thumbUrl = toRelativeUrl('outbound', tenantId, thumbFile);
      } catch (_scErr2) {
        logBestEffortError('media.best_effort', _scErr2);
      }
    } else {
      const blur = await this.createBlurThumb(hdBuf, mime);
      if (blur) {
        const thumbFile = `${stem}_thumb.jpg`;
        try {
          fs.writeFileSync(path.join(dir, thumbFile), blur.data);
          thumbUrl = toRelativeUrl('outbound', tenantId, thumbFile);
        } catch (_scErr2) {
          logBestEffortError('media.best_effort', _scErr2);
        }
      }
    }

    return {
      scope: 'outbound',
      tenantId,
      hdPath,
      hdUrl: toRelativeUrl('outbound', tenantId, hdFile),
      thumbUrl,
    };
  }

  /**
   * Menyimpan BUKTI PEMBAYARAN ke folder permanen terpisah dari media chat.
   *
   * Kontrak: bukti finansial TIDAK BOLEH ikut `pruneToLowWatermark` maupun
   * `deleteExpiredMedia`. Folder `payment-proofs/` sengaja berada di luar
   * `inbound/` dan `outbound/` sehingga tidak tersentuh kedua pembersih itu
   * dan tidak dihitung ke kuota media chat.
   *
   * `fileName` dipertahankan untuk kompatibilitas pemanggil; nama file aktual
   * selalu UUID agar tidak menimpa bukti lain.
   */
  public async savePaymentProof(params: {
    tenantId: string;
    buffer: Buffer;
    mimeType?: string;
    fileName?: string;
  }): Promise<{ hdPath: string; hdUrl: string; sizeBytes: number }> {
    const { tenantId, buffer } = params;
    const mime = params.mimeType && ALLOWED_MIME.has(params.mimeType) ? params.mimeType : 'image/jpeg';
    if (!buffer || buffer.length === 0) {
      throw new Error('Bukti pembayaran kosong.');
    }
    if (buffer.length > MAX_OUTBOUND_BYTES) {
      throw new Error(`Bukti pembayaran terlalu besar (maks ${MAX_OUTBOUND_BYTES / (1024 * 1024)} MB).`);
    }
    const ext = resolveExtForSave(mime, buffer);
    const dir = paymentProofDir(tenantId);
    const stem = randomUUID().replace(/-/g, '');
    const file = `${stem}.${ext}`;
    const hdPath = path.join(dir, file);
    await fs.promises.writeFile(hdPath, buffer);
    return { hdPath, hdUrl: toPaymentProofUrl(tenantId, file), sizeBytes: buffer.length };
  }

  /** Resolve file bukti bayar dengan proteksi path traversal (untuk route privat). */
  public resolvePaymentProofFile(tenantId: string, filename: string): string | null {
    if (!filename || filename !== path.basename(filename)) return null;
    if (!/^[a-f0-9]{32}\.(jpe?g|png|webp|gif|avif)$/i.test(filename)) return null;
    const full = path.join(paymentProofDir(tenantId), filename);
    return fs.existsSync(full) ? full : null;
  }

  /**
   * Menulis media inbound (gambar dari customer) menjadi file lokal (HD + blur thumb).
   */
  public async saveInboundMedia(params: {
    tenantId: string;
    buffer: Buffer;
    mimeType?: string;
  }): Promise<{ hdPath: string; hdUrl: string; thumbPath: string | null; thumbUrl: string | null }> {
    const { tenantId, buffer, mimeType } = params;
    const mime = (mimeType || '').trim().toLowerCase();
    assertInboundMediaBudget(buffer.length, mime);
    const ext = resolveExtForSave(mime, buffer);
    const effectiveMime = mime || (ext === 'jpg' || ext === 'png' || ext === 'webp' || ext === 'gif' ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : 'application/octet-stream');

    await this.enforceQuota(tenantId, buffer.length);

    const dir = scopeDir('inbound', tenantId);
    const stem = randomUUID().replace(/-/g, '');
    const file = `${stem}.${ext}`;
    const hdPath = path.join(dir, file);
    fs.writeFileSync(hdPath, buffer);

    let thumbPath: string | null = null;
    let thumbUrl: string | null = null;
    if (effectiveMime.startsWith('image/')) {
      const blur = await this.createBlurThumb(buffer, effectiveMime);
      if (blur) {
        const thumbFile = `${stem}_thumb.jpg`;
        try {
          thumbPath = path.join(dir, thumbFile);
          fs.writeFileSync(thumbPath, blur.data);
          thumbUrl = toRelativeUrl('inbound', tenantId, thumbFile);
        } catch (_scErr2) {
          logBestEffortError('media.best_effort', _scErr2);
        }
      }
    }

    return { hdPath, hdUrl: toRelativeUrl('inbound', tenantId, file), thumbPath, thumbUrl };
  }

  /**
   * Generate thumbnail pratinjau (JPEG, default lebar 480px kualitas 60).
   * Ukuran target ±35–50 KB — cukup untuk pratinjau Live Chat, jauh lebih kecil
   * dari HD sehingga kuota tidak habis oleh thumbnail (insiden 2026-11-20).
   * Best-effort: null bila gagal (mis. file korup / sharp tidak tersedia).
   */
  public async createBlurThumb(
    buffer: Buffer,
    _mimeType?: string
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    const res = await this.createBlurThumbDetailed(buffer);
    if (res.ok) return { data: res.data, mimeType: res.mimeType };
    console.warn('[MEDIA] Gagal generate thumbnail:', res.message);
    return null;
  }

  /**
   * Varian terperinci createBlurThumb yang membedakan dua kelas kegagalan:
   * - 'invalid': header gambar tak terbaca / tanpa dimensi → file korup atau
   *   bukan gambar asli (aman untuk dibersihkan).
   * - 'engine': header LOLOS metadata (gambar valid) tetapi tahap encode gagal,
   *   atau modul sharp/libvips tak termuat → gangguan mesin, HD WAJIB
   *   dipertahankan agar tidak terjadi mass data-loss.
   */
  private async createBlurThumbDetailed(buffer: Buffer): Promise<BlurThumbResult> {
    let sharp: any;
    try {
      sharp = (await import('sharp')).default;
    } catch (err: any) {
      return { ok: false, reason: 'engine', message: err?.message || String(err) };
    }

    let meta: any;
    try {
      meta = await sharp(buffer, { failOn: 'none' }).metadata();
    } catch (err: any) {
      return { ok: false, reason: 'invalid', message: err?.message || String(err) };
    }
    if (!meta?.width || !meta?.height) {
      return { ok: false, reason: 'invalid', message: 'metadata tanpa dimensi' };
    }

    try {
      let pipeline = sharp(buffer, { failOn: 'none' });
      // Ukuran/kuantitas thumbnail dapat diatur tanpa deploy (env), default
      // 480px/q60 agar 1 thumbnail ±35–50 KB, bukan ±90 KB seperti sebelumnya.
      const maxWidth = Math.max(120, Number(process.env.MEDIA_THUMB_MAX_WIDTH ?? 480) || 480);
      const quality = Math.min(95, Math.max(30, Number(process.env.MEDIA_THUMB_QUALITY ?? 60) || 60));
      if (meta.width > maxWidth || meta.height > maxWidth) {
        pipeline = pipeline.resize({ width: maxWidth, withoutEnlargement: true });
      }
      const data = await pipeline.jpeg({ quality }).toBuffer();
      if (!data || data.length === 0) {
        return { ok: false, reason: 'invalid', message: 'output JPEG kosong' };
      }
      return { ok: true, data, mimeType: 'image/jpeg' };
    } catch (err: any) {
      // Header valid tetapi encode gagal → gangguan mesin, bukan file korup.
      return { ok: false, reason: 'engine', message: err?.message || String(err) };
    }
  }

  /**
   * Mengompres gambar agar dimensi terpanjangnya tidak melebihi maxDim (JPEG q80).
   * Gambar yang sudah ≤ maxDim dikembalikan apa adanya (tanpa re-encode).
   * Dipakai untuk bukti bayar & media penting lain — hemat MQL & beban server.
   */
  public async resizeImageToMax(buffer: Buffer, maxDim: number, quality = 80): Promise<Buffer> {
    try {
      const sharp = (await import('sharp')).default;
      const meta = await sharp(buffer, { failOn: 'none' }).metadata();
      if (!meta.width || !meta.height) return buffer;
      const longest = Math.max(meta.width, meta.height);
      if (longest <= maxDim) return buffer;
      return await sharp(buffer, { failOn: 'none' })
        .rotate()
        .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality })
        .toBuffer();
    } catch (err: any) {
      console.warn('[MEDIA] Gagal resize gambar (dikirim asli):', err?.message || err);
      return buffer;
    }
  }

  /**
   * Mengompres gambar menjadi 1/divisor dari dimensi terpanjang (JPEG q80,
   * minimal 120px agar tetap terbaca). Dipakai pricelist — konsisten dengan
   * versi kecil yang dikirim ke WhatsApp.
   */
  public async resizeImageToFraction(buffer: Buffer, divisor: number, quality = 80): Promise<Buffer> {
    try {
      const sharp = (await import('sharp')).default;
      const meta = await sharp(buffer, { failOn: 'none' }).metadata();
      if (!meta.width || !meta.height) return buffer;
      const targetDim = Math.max(120, Math.round(Math.max(meta.width, meta.height) / divisor));
      return await sharp(buffer, { failOn: 'none' })
        .rotate()
        .resize({ width: targetDim, height: targetDim, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality })
        .toBuffer();
    } catch (err: any) {
      console.warn('[MEDIA] Gagal resize pecahan gambar (dikirim asli):', err?.message || err);
      return buffer;
    }
  }

  /**
   * Menuliskan badge / watermark semi-transparan berisi koordinat GPS,
   * timestamp waktu, dan catatan patokan di atas foto rumah pasien.
   */
  public async overlayGpsBadge(
    buffer: Buffer,
    info: {
      lat?: number | null;
      lng?: number | null;
      customerName?: string | null;
      customerHonorific?: string | null;
      address?: string | null;
      kelurahan?: string | null;
      kecamatan?: string | null;
      landmark?: string | null;
      takerName?: string | null;
      staffName?: string | null;
      brandName?: string | null;
      timestamp?: string;
    }
  ): Promise<Buffer> {
    const hasCoords = info.lat != null && info.lng != null;
    const cleanCust = stripControlChars(info.customerName || '');
    const cleanKel = stripControlChars(info.kelurahan || '');
    const cleanKec = stripControlChars(info.kecamatan || '');
    const cleanLandmark = stripControlChars(info.landmark || '');
    const cleanTaker = stripControlChars(info.takerName || info.staffName || '');
    const cleanBrand = resolveWatermarkBrand(info.brandName);
    const honorific = resolveCustomerHonorific(info.customerHonorific);

    if (!hasCoords && !cleanKel && !cleanKec && !cleanLandmark && !cleanCust) return buffer;

    try {
      const sharp = (await import('sharp')).default;
      // Normalisasi EXIF dulu (kunci orientasi visual), baru baca dimensi.
      // Mencegah SVG portrait/landscape terbalik → "must have same dimensions".
      const normalized = await sharp(buffer, { failOn: 'none' }).rotate().toBuffer();
      const meta = await sharp(normalized, { failOn: 'none' }).metadata();
      const width = meta.width || 800;
      const height = meta.height || 600;

      const dateObj = new Date();
      const timeStr =
        info.timestamp ||
        dateObj.toLocaleDateString('id-ID', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Jakarta',
        }) + ' WIB';

      let areaText = '';
      if (cleanKel && cleanKec) {
        areaText = ` · Kel. ${cleanKel}, Kec. ${cleanKec}`;
      } else if (cleanKel || cleanKec) {
        areaText = ` · ${cleanKel || cleanKec}`;
      }

      const custPrefix = cleanCust ? `${honorific} ${cleanCust} · ` : '';

      let latLngText = `Panduan Lokasi ${cleanCust ? honorific + ' ' + cleanCust : 'Pasien'}`;
      if (hasCoords) {
        const latNum = Number(info.lat);
        const lngNum = Number(info.lng);
        const latStr = Number.isFinite(latNum) ? latNum.toFixed(6) : String(info.lat);
        const lngStr = Number.isFinite(lngNum) ? lngNum.toFixed(6) : String(info.lng);
        latLngText = `GPS: ${latStr}, ${lngStr} · ${custPrefix}${cleanKel || cleanKec ? 'Kel. ' + cleanKel + ', Kec. ' + cleanKec : ''}`.replace(/ · $/, '');
      } else if (areaText) {
        latLngText = `${custPrefix}Area:${areaText}`;
      }

      const subParts: string[] = [];
      if (cleanTaker) subParts.push(`Foto: ${cleanTaker}`);
      if (cleanLandmark) subParts.push(`Patokan: ${cleanLandmark}`);
      subParts.push(timeStr);
      const subText = subParts.join(' · ');

      const { svg } = buildGpsBadgeSvg(width, height, { latLngText, subText, brand: cleanBrand });
      const svgOverlay = Buffer.from(svg);

      return await sharp(normalized, { failOn: 'none' })
        .composite([{ input: svgOverlay, top: 0, left: 0 }])
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch (err: any) {
      console.warn('[MEDIA] Gagal overlay GPS badge (tetap gunakan gambar asli):', err?.message || err);
      return buffer;
    }
  }

  /**
   * Mengonversi relative URL /media/... menjadi:
   * - path absolut lokal   → untuk pengiriman via WAHA (client membaca file langsung)
   * - URL publik penuh     → untuk pengiriman via WABA (Meta fetch link)
   */
  public resolveOutboundForProvider(relativeUrl: string, provider: 'WAHA' | 'WABA'): string | null {
    if (!relativeUrl.startsWith('/media/outbound/')) return null;
    if (provider === 'WABA') {
      // P3-5: provider-aware — cek eksistensi dulu, fallback ke thumb bila HD expired.
      // resolveThumbRelativeUrl wajib dipakai di sini (bukan resolveThumbFallback yang
      // mengembalikan path absolut) agar URL publik thumb benar-benar terbentuk.
      const hdPath = this.filePathFromRelativeUrl(relativeUrl);
      if (hdPath && fs.existsSync(hdPath)) {
        const hdPublic = this.getPublicMediaUrl(relativeUrl);
        if (hdPublic) return hdPublic;
      }
      const thumbRel = this.resolveThumbRelativeUrl(relativeUrl);
      if (thumbRel) return this.getPublicMediaUrl(thumbRel);
      // HD hilang & thumb juga hilang → jangan paksa Meta fetch URL mati
      return null;
    }
    const hdPath = this.filePathFromRelativeUrl(relativeUrl);
    if (hdPath && fs.existsSync(hdPath)) return hdPath;
    return this.resolveThumbFallback(relativeUrl);
  }

  /**
   * Mengubah relative URL /media/... menjadi absolute path di filesystem.
   */
  public filePathFromRelativeUrl(relativeUrl: string): string | null {
    const match = relativeUrl.match(/^\/media\/(outbound|inbound|payment-proofs)\/([^/]+)\/([^/]+)$/);
    if (!match) return null;
    let tenantSegment = match[2];
    let fileSegment = match[3];
    try {
      tenantSegment = decodeURIComponent(tenantSegment);
      fileSegment = decodeURIComponent(fileSegment);
    } catch {
      return null;
    }
    if (
      tenantSegment.includes('..') ||
      fileSegment.includes('..') ||
      tenantSegment.includes('/') ||
      tenantSegment.includes('\\') ||
      fileSegment.includes('/') ||
      fileSegment.includes('\\')
    ) {
      return null;
    }
    const resolvedMediaRoot = path.resolve(MEDIA_ROOT);
    const resolvedPath = path.resolve(MEDIA_ROOT, match[1], tenantSegment, fileSegment);
    if (!resolvedPath.startsWith(resolvedMediaRoot + path.sep)) {
      return null;
    }
    return resolvedPath;
  }

  /**
   * Cari file thumbnail di disk untuk sebuah relative URL HD.
   * Murni lookup (TANPA sharp). Berlaku baik HD ada maupun HD hilang.
   * Mengembalikan path absolut + URL relatif publik agar pemanggil tidak
   * keliru memakai path absolut sebagai `<img src>`.
   */
  private findThumbFile(relativeUrl: string): { abs: string; rel: string } | null {
    const match = relativeUrl.match(/^\/media\/(outbound|inbound)\/([^/]+)\/([^/]+)$/);
    if (!match) return null;
    if (isThumbName(match[3])) return null; // sudah thumb, tidak fallback balik
    const scope = match[1] as 'outbound' | 'inbound';
    const tenantId = match[2];
    const hdFile = match[3];
    let thumbDir: string;
    try {
      thumbDir = tenantMediaBase(scope, tenantId);
    } catch {
      return null;
    }
    const candidates = [
      withThumbName(hdFile), // thumb ekstensi sama (thumb kustom)
      `${hdFile.replace(/(\.\w+)$/, '')}_thumb.jpg`, // blur thumb default .jpg
    ];
    for (const name of candidates) {
      const abs = path.join(thumbDir, name);
      if (!abs.startsWith(MEDIA_ROOT)) continue;
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        return { abs, rel: toRelativeUrl(scope, tenantId, name) };
      }
    }
    return null;
  }

  /**
   * URL relatif thumbnail publik (mis. `/media/outbound/<tenant>/<stem>_thumb.jpg`)
   * bila file thumb ada di disk. BERBEDA dari `resolveThumbFallback` yang
   * mengembalikan path absolut dan hanya aktif saat HD hilang.
   * Tidak memicu pembuatan file — murni lookup (tanpa sharp).
   */
  public resolveThumbRelativeUrl(relativeUrl: string): string | null {
    return this.findThumbFile(relativeUrl)?.rel ?? null;
  }

  /**
   * Fallback ke thumbnail (_thumb.*) bila file HD tidak ada di disk.
   * Hanya untuk URL /media/... valid, bukan thumb, HD hilang, thumb ada & di dalam MEDIA_ROOT.
   * Coba ekstensi yang sama dulu, lalu fallback ke .jpg (blur thumb default).
   */
  public resolveThumbFallback(relativeUrl: string): string | null {
    const match = relativeUrl.match(/^\/media\/(outbound|inbound)\/([^/]+)\/([^/]+)$/);
    if (!match) return null;
    if (isThumbName(match[3])) return null; // sudah thumb, tidak fallback balik
    const hdPath = this.filePathFromRelativeUrl(relativeUrl);
    if (!hdPath || fs.existsSync(hdPath)) return null; // HD ada, tidak perlu fallback
    return this.findThumbFile(relativeUrl)?.abs ?? null;
  }

  /**
   * Melakukan stream file media ke Response (published via HTTP handler).
   */
  public resolveRelativeUrl(scope: 'outbound' | 'inbound', tenantId: string, filename: string): string {
    return toRelativeUrl(scope, tenantId, filename);
  }

  /**
   * Menghapus file media dari disk berdasarkan relativeUrl /media/... (best-effort).
   */
  public deleteFile(relativeUrl: string): boolean {
    const abs = this.filePathFromRelativeUrl(relativeUrl);
    if (!abs) return false;
    try {
      fs.unlinkSync(abs);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Mencabut retensi default via env atau default 30 hari.
   */
  public getEnvRetentionDays(): number {
    const n = parseInt(process.env.MEDIA_RETENTION_DAYS || '', 10);
    return Number.isFinite(n) && n > 0 ? n : 30;
  }

  /**
   * Membaca media_retention_days per tenant; fallback env bila DB offline / row tak ada.
   */
  public async getRetentionDays(tenantId: string): Promise<number> {
    try {
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
      if (tenant && tenant.media_retention_days > 0) return tenant.media_retention_days;
      return this.getEnvRetentionDays();
    } catch {
      return this.getEnvRetentionDays();
    }
  }

  /**
   * Kuota media per tenant (bytes). Sumber: tenants.media_quota_bytes → env
   * MEDIA_QUOTA_BYTES → default 200 MB. 0 = tanpa batas.
   */
  public async getQuotaBytes(tenantId: string): Promise<number> {
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { media_quota_bytes: true },
      });
      if (tenant && tenant.media_quota_bytes > 0) return tenant.media_quota_bytes;
    } catch (_scErr2) {
      logBestEffortError('media.tenant_findUnique', _scErr2);
    }
    const n = parseInt(process.env.MEDIA_QUOTA_BYTES || '', 10);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_QUOTA_BYTES;
  }

  /**
   * Retensi pesan (teks chat) per tenant (hari). Sumber: tenants.message_retention_days
   * → env MESSAGE_RETENTION_DAYS → default 120.
   */
  public async getMessageRetentionDays(tenantId: string): Promise<number> {
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { message_retention_days: true },
      });
      if (tenant && tenant.message_retention_days > 0) return tenant.message_retention_days;
    } catch (_scErr2) {
      logBestEffortError('media.tenant_findUnique', _scErr2);
    }
    const n = parseInt(process.env.MESSAGE_RETENTION_DAYS || '', 10);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_MESSAGE_RETENTION_DAYS;
  }

  private mediaUsageCache = new Map<string, { bytes: number; expiresAt: number }>();
  private _sharpAvailable: boolean | null = null;

  private async isSharpAvailable(): Promise<boolean> {
    if (this._sharpAvailable !== null) return this._sharpAvailable;
    try {
      const sharpMod = (await import('sharp')).default;
      this._sharpAvailable = typeof sharpMod === 'function';
    } catch {
      this._sharpAvailable = false;
    }
    return this._sharpAvailable;
  }

  public clearUsageCache(tenantId?: string): void {
    this._sharpAvailable = null;
    if (tenantId) {
      this.mediaUsageCache.delete(tenantId);
    } else {
      this.mediaUsageCache.clear();
    }
  }

  /**
   * Membersihkan duplikat thumbnail ber-ekstensi salah (mis. stem_thumb.png padahal isinya JPEG)
   * khusus di folder inbound yang merupakan artefak dari penamaan ensureThumbForHd lama.
   */
  private cleanupLegacyInboundThumbDuplicate(inboundDir: string, hdName: string): void {
    const stem = hdName.replace(/(\.\w+)$/, '');
    const canonicalThumb = path.join(inboundDir, `${stem}_thumb.jpg`);
    if (!fs.existsSync(canonicalThumb)) return;

    for (const wrongExt of ['png', 'webp', 'gif']) {
      const wrongThumb = path.join(inboundDir, `${stem}_thumb.${wrongExt}`);
      if (fs.existsSync(wrongThumb)) {
        try {
          const head = Buffer.alloc(3);
          const fd = fs.openSync(wrongThumb, 'r');
          fs.readSync(fd, head, 0, 3, 0);
          fs.closeSync(fd);
          if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
            fs.unlinkSync(wrongThumb);
          }
        } catch {
          // safe-catch-ok: best-effort resource/handle/stream cleanup or lock continuation
        }
      }
    }
  }

  /**
   * Mengambil pemakaian byte disk secara async dengan in-memory cache (TTL 60s)
   * untuk mencegah pemblokiran event loop Node.js pada burst upload.
   */
  public async getTenantMediaUsageBytesAsync(tenantId: string): Promise<number> {
    const cached = this.mediaUsageCache.get(tenantId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.bytes;
    }

    let total = 0;
    for (const scope of ['outbound', 'inbound'] as const) {
      const base = tenantMediaBase(scope, tenantId);
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        try {
          const st = await fs.promises.stat(path.join(base, entry.name));
          total += st.size;
        } catch (_scErr2) {
          logBestEffortError('media.best_effort', _scErr2);
        }
      }
    }

    this.mediaUsageCache.set(tenantId, { bytes: total, expiresAt: Date.now() + 60_000 });
    return total;
  }

  /**
   * Total byte media yang dipakai tenant (outbound + inbound) di disk.
   * Versi sinkron dipertahankan untuk kompatibilitas pemanggil yang ada.
   */
  public getTenantMediaUsageBytes(tenantId: string): number {
    const cached = this.mediaUsageCache.get(tenantId);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.bytes;
    }
    let total = 0;
    for (const scope of ['outbound', 'inbound'] as const) {
      const base = tenantMediaBase(scope, tenantId);
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        try {
          total += fs.statSync(path.join(base, entry.name)).size;
        } catch (_scErr2) {
          logBestEffortError('media.best_effort', _scErr2);
        }
      }
    }
    this.mediaUsageCache.set(tenantId, { bytes: total, expiresAt: Date.now() + 60_000 });
    return total;
  }

  /**
   * Auto-pruning cerdas berbasis watermark (High 85% -> Low 65%):
   * Menghapus file HD inbound terlama hingga sisa pemakaian berada di bawah LOW_WATERMARK_RATIO * quota.
   * - Thumbnail (_thumb.*) WAJIB dipertahankan agar UI Live Chat tidak broken image.
   * - Gambar pricelist tenant (pricelist_image_url) diproteksi permanen.
   * - Berjalan async non-blocking.
   */
  public async pruneToLowWatermark(
    tenantId: string,
    quota: number
  ): Promise<{ freedBytes: number; filesRemoved: number }> {
    const targetUsage = Math.floor(quota * LOW_WATERMARK_RATIO);
    let currentUsage = await this.getTenantMediaUsageBytesAsync(tenantId);
    if (currentUsage <= targetUsage) {
      return { freedBytes: 0, filesRemoved: 0 };
    }

    let freedBytes = 0;
    let filesRemoved = 0;
    let skippedNew = 0;
    const minAgeMs = Math.max(0, Number(process.env.MEDIA_HD_MIN_AGE_HOURS ?? 24)) * 3600_000;

    // Proteksi pricelist image (config tenant permanen)
    let pricelistRel: string | undefined;
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { pricelist_image_url: true },
      });
      if (tenant?.pricelist_image_url) pricelistRel = tenant.pricelist_image_url;
    } catch (_scErr2) {
      logBestEffortError('media.tenant_findUnique', _scErr2);
    }

    // Prioritas pembersihan: inbound (media kiriman customer), baru kemudian outbound
    for (const scope of ['inbound', 'outbound'] as const) {
      if (currentUsage <= targetUsage) break;

      const base = tenantMediaBase(scope, tenantId);
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(base, { withFileTypes: true });
      } catch {
        continue;
      }

      interface FileCandidate {
        name: string;
        fullPath: string;
        mtimeMs: number;
        size: number;
        scope: 'inbound' | 'outbound';
      }

      const candidates: FileCandidate[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (isThumbName(entry.name)) continue; // Thumbnail abadi!
        const relUrl = toRelativeUrl(scope, tenantId, entry.name);
        if (pricelistRel && relUrl === pricelistRel) continue; // Proteksi pricelist

        const fullPath = path.join(base, entry.name);
        try {
          const st = await fs.promises.stat(fullPath);
          candidates.push({
            name: entry.name,
            fullPath,
            mtimeMs: st.mtimeMs,
            size: st.size,
            scope,
          });
        } catch (_scErr2) {
          logBestEffortError('media.best_effort', _scErr2);
        }
      }

      // Urutkan tertua lebih dulu (ascending)
      candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);

      for (const candidate of candidates) {
        if (currentUsage <= targetUsage) break;
        // Foto/berkas yang baru masuk tidak boleh menjadi korban pemangkasan kuota.
        // Tanpa guard ini, kuota yang penuh oleh thumbnail akan menghapus SEMUA HD,
        // termasuk foto yang baru dikirim beberapa menit lalu (insiden 2026-11-20).
        if (Date.now() - candidate.mtimeMs < minAgeMs) {
          skippedNew++;
          continue;
        }
        const relUrl = toRelativeUrl(candidate.scope, tenantId, candidate.name);

        if (candidate.scope === 'inbound') {
          this.cleanupLegacyInboundThumbDuplicate(path.dirname(candidate.fullPath), candidate.name);
        }

        if (candidate.size === 0) {
          try {
            await fs.promises.unlink(candidate.fullPath);
            filesRemoved++;
          } catch { /* safe-catch-ok: best-effort temporary file or dir cleanup */ }
          continue;
        }

        const res = await this.ensureThumbForHd(candidate.scope, tenantId, candidate.name, candidate.fullPath);
        if (res.status === 'engine-unavailable') {
          console.warn(`[MEDIA WATERMARK PRUNE] HD dipertahankan (engine thumbnail tak tersedia): ${candidate.fullPath}`);
          continue;
        }
        if (res.status === 'corrupt-image') {
          console.warn(`[MEDIA WATERMARK PRUNE] Gambar korup dihapus demi kuota: ${candidate.fullPath}`);
        }

        try {
          await fs.promises.unlink(candidate.fullPath);
          currentUsage -= candidate.size;
          freedBytes += candidate.size;
          filesRemoved++;
        } catch {
          continue;
        }

        await this.updateMediaRefsAfterHdDelete(tenantId, relUrl, res.status === 'thumb' ? res.thumbRel : null);
      }
    }

    this.mediaUsageCache.delete(tenantId);
    console.log(`[MEDIA WATERMARK PRUNE] Tenant ${tenantId}: freed ${(freedBytes / (1024 * 1024)).toFixed(1)} MB (${filesRemoved} files removed, ${skippedNew} file baru dilewati). New usage: ${(currentUsage / (1024 * 1024)).toFixed(1)} MB.`);
    return { freedBytes, filesRemoved };
  }

  /**
   * Validasi kuota tenant sebelum menyimpan media baru.
   * Jika mendekati batas (HIGH_WATERMARK_RATIO) atau melebihi kuota, lakukan auto-pruning ke low watermark.
   */
  private async enforceQuota(tenantId: string, newBytes: number): Promise<void> {
    const quota = await this.getQuotaBytes(tenantId);
    if (quota <= 0) return;
    let usage = await this.getTenantMediaUsageBytesAsync(tenantId);

    if (usage + newBytes > quota * HIGH_WATERMARK_RATIO) {
      await this.pruneToLowWatermark(tenantId, quota);
      usage = await this.getTenantMediaUsageBytesAsync(tenantId);
    }

    if (usage + newBytes > quota) {
      const quotaMb = Math.ceil(quota / (1024 * 1024));
      const usedMb = (usage / (1024 * 1024)).toFixed(1);
      throw new Error(`Kuota media tenant ${quotaMb} MB sudah penuh (terpakai ${usedMb} MB). Upload dibatalkan.`);
    }
  }

  /**
   * Hapus file media (outbound & inbound) yang umurnya > retentionDays (retensi 30 hari).
   * - HD lama dihapus, blur thumb dipertahankan (pratinjau history tidak rusak).
   * - File tanpa thumb dibuatkan blur thumb dulu; bila gagal, HD dipertahankan.
   * - Gambar pricelist (tenants.pricelist_image_url) dikecualikan — permanen.
   * - Referensi payload_raw.media pada pesan terkait diperbarui (hdUrl → null).
   * Best-effort: setiap langkah gagal tidak menghentikan proses.
   */
  public async deleteExpiredMedia(tenantId: string, retentionDays: number): Promise<number> {
    const cutoff = Date.now() - retentionDays * DAY_MS;
    let removed = 0;

    // Proteksi pricelist image (config tenant, bukan media chat history).
    let pricelistRel: string | undefined;
    try {
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { pricelist_image_url: true },
      });
      if (tenant?.pricelist_image_url) pricelistRel = tenant.pricelist_image_url;
    } catch (_scErr2) {
      logBestEffortError('media.tenant_findUnique', _scErr2);
    }

    const processDir = async (scope: 'outbound' | 'inbound') => {
      const base = tenantMediaBase(scope, tenantId);
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(base, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = path.join(base, entry.name);

        // Thumbnail dikelola oleh purge pesan (message_retention_days), bukan retensi HD.
        if (isThumbName(entry.name)) continue;

        let st: fs.Stats;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        if (st.mtimeMs >= cutoff) continue; // belum kadaluarsa

        const relUrl = toRelativeUrl(scope, tenantId, entry.name);
        if (pricelistRel && relUrl === pricelistRel) continue; // pricelist permanen

        if (scope === 'inbound') {
          this.cleanupLegacyInboundThumbDuplicate(base, entry.name);
        }

        if (st.size === 0) {
          try {
            fs.unlinkSync(full);
            removed++;
          } catch { /* safe-catch-ok: best-effort temporary file or dir cleanup */ }
          continue;
        }

        const res = await this.ensureThumbForHd(scope, tenantId, entry.name, full);
        if (res.status === 'engine-unavailable') {
          console.warn(`[MEDIA RETENTION] HD tanpa ganti blur dipertahankan (engine thumbnail tak tersedia): ${relUrl}`);
          continue;
        }
        if (res.status === 'corrupt-image') {
          console.warn(`[MEDIA RETENTION] Gambar korup dihapus saat retensi: ${relUrl}`);
        }

        try {
          fs.unlinkSync(full);
          removed++;
        } catch {
          continue;
        }
        await this.updateMediaRefsAfterHdDelete(tenantId, relUrl, res.status === 'thumb' ? res.thumbRel : null);
      }
    };

    await processDir('outbound');
    await processDir('inbound');
    return removed;
  }

  /**
   * Pastikan file HD punya blur thumb di disk (pakai yang ada atau generate baru).
   * Mengembalikan status terstruktur (thumb | not-image | corrupt-image | engine-unavailable).
   */
  private async ensureThumbForHd(
    scope: 'outbound' | 'inbound',
    tenantId: string,
    hdName: string,
    hdFullPath: string
  ): Promise<EnsureThumbResult> {
    const thumbDir = path.dirname(hdFullPath);
    const thumbNameSameExt = withThumbName(hdName);
    const thumbPathSameExt = path.join(thumbDir, thumbNameSameExt);
    if (fs.existsSync(thumbPathSameExt)) {
      return { status: 'thumb', thumbRel: toRelativeUrl(scope, tenantId, thumbNameSameExt) };
    }

    const stem = hdName.replace(/(\.\w+)$/, '');
    const blurThumbName = `${stem}_thumb.jpg`;
    const blurThumbPath = path.join(thumbDir, blurThumbName);
    if (fs.existsSync(blurThumbPath)) {
      return { status: 'thumb', thumbRel: toRelativeUrl(scope, tenantId, blurThumbName) };
    }

    let hdBuf: Buffer;
    try {
      hdBuf = fs.readFileSync(hdFullPath);
    } catch {
      return { status: 'engine-unavailable' };
    }

    if (hdBuf.length === 0) {
      return { status: 'corrupt-image' };
    }

    const magic = detectKindFromMagic(hdBuf);
    if (magic && magic.kind !== 'image') {
      return { status: 'not-image' };
    }
    if (!magic && !IMAGE_EXT_RE.test(hdName)) {
      return { status: 'not-image' };
    }

    if (!(await this.isSharpAvailable())) {
      return { status: 'engine-unavailable' };
    }

    const blur = await this.createBlurThumbDetailed(hdBuf);
    if (!blur.ok) {
      return blur.reason === 'invalid'
        ? { status: 'corrupt-image' }
        : { status: 'engine-unavailable' };
    }

    try {
      fs.writeFileSync(blurThumbPath, blur.data);
      return { status: 'thumb', thumbRel: toRelativeUrl(scope, tenantId, blurThumbName) };
    } catch {
      return { status: 'engine-unavailable' };
    }
  }

  /**
   * Perbarui referensi media pada pesan yang menunjuk ke HD yang baru dihapus:
   * hdUrl → null, dan url (legacy inbound) → thumbUrl bila ada (atau di-unset bila non-image).
   */
  private async updateMediaRefsAfterHdDelete(
    tenantId: string,
    hdRelUrl: string,
    thumbRelUrl: string | null
  ): Promise<void> {
    try {
      // 1) Pesan: baca → ubah `media` di memori → tulis payload utuh.
      //    DILARANG memakai operasi JSON Prisma (`path`/`set`/`unset`) di `data`:
      //    Prisma 5 menyimpannya sebagai nilai literal dan menimpa seluruh payload.
      const rows = await prisma.message.findMany({
        where: {
          tenant_id: tenantId,
          OR: [
            { payload_raw: { path: ['media', 'hdUrl'], equals: hdRelUrl } },
            { payload_raw: { path: ['media', 'url'], equals: hdRelUrl } },
          ],
        },
        select: { id: true, payload_raw: true },
      });
      for (const row of rows) {
        const patched = patchMediaRefs(row.payload_raw, hdRelUrl, thumbRelUrl);
        if (!patched.changed) continue;
        await prisma.message.updateMany({
          where: { id: row.id, tenant_id: tenantId },
          data: { payload_raw: patched.next },
        });
      }

      // 2) Customer: rewrite house_photo_url tanpa menimpa key preferences lain.
      if (thumbRelUrl) {
        const customers = await prisma.customer.findMany({
          where: {
            tenant_id: tenantId,
            preferences: { path: ['house_photo_url'], equals: hdRelUrl },
          },
          select: { id: true, preferences: true },
        });
        for (const c of customers) {
          const pref = (c.preferences && typeof c.preferences === 'object' && !Array.isArray(c.preferences))
            ? (c.preferences as Record<string, any>)
            : {};
          await prisma.customer.updateMany({
            where: { id: c.id, tenant_id: tenantId },
            data: { preferences: { ...pref, house_photo_url: thumbRelUrl } },
          });
        }
      }
    } catch (_scErr2) {
      logBestEffortError('media.message_findMany', _scErr2);
    }
  }

  /**
   * Hapus record pesan (teks chat) yang umurnya > messageRetentionDays (retensi 120 hari)
   * beserta file media yang hanya dirujuk pesan tersebut (thumb yatim).
   * Customer & conversation tetap dipertahankan. Best-effort saat DB offline.
   */
  public async deleteExpiredMessages(
    tenantId: string,
    retentionDays: number
  ): Promise<{ deleted: number; mediaFiles: number }> {
    const cutoff = new Date(Date.now() - retentionDays * DAY_MS);
    let deleted = 0;
    let mediaFiles = 0;
    try {
      // P3-5: paginasi mediaFiles (take:5000 per batch) → hitung semua, bukan 5000 pertama saja
      let skip = 0;
      while (true) {
        const batch = await prisma.message.findMany({
          where: { tenant_id: tenantId, created_at: { lt: cutoff } },
          select: { payload_raw: true },
          take: 5000,
          skip,
        });
        if (batch.length === 0) break;
        for (const m of batch) {
          const media = (m.payload_raw as any)?.media;
          for (const u of [media?.hdUrl, media?.url, media?.thumbUrl]) {
            if (typeof u === 'string' && u.startsWith('/media/')) {
              if (this.deleteFile(u)) mediaFiles++;
            }
          }
        }
        if (batch.length < 5000) break;
        skip += 5000;
      }
      const res = await prisma.message.deleteMany({
        where: { tenant_id: tenantId, created_at: { lt: cutoff } },
      });
      deleted = res?.count ?? 0;
    } catch (_scErr2) {
      logBestEffortError('media.message_findMany', _scErr2);
    }
    return { deleted, mediaFiles };
  }

  /**
   * Sapu THUMBNAIL yatim (tidak direferensikan pesan/customer/konfigurasi mana
   * pun). Dipakai untuk membebaskan kuota tanpa menyentuh HD yang mungkin masih
   * dipakai Quick Reply/QRIS/pricelist. Aman: hanya file yatim yang lebih tua
   * dari `minAgeHours` dan TIDAK pernah menyentuh folder payment-proofs.
   *
   * GERBANG KESELAMATAN: menolak berjalan bila masih ada pesan dengan
   * payload_raw rusak (`unset`) — jalankan backfill dulu agar thumbnail tidak
   * dianggap yatim lalu terhapus.
   */
  public async sweepOrphanMedia(
    tenantId: string,
    opts: { dryRun?: boolean; minAgeHours?: number; force?: boolean } = {}
  ): Promise<{
    scanned: number;
    orphans: number;
    deleted: number;
    freedBytes: number;
    skippedBecauseCorrupt: number;
    aborted?: boolean;
  }> {
    const dryRun = opts.dryRun !== false;
    const minAgeMs = Math.max(0, opts.minAgeHours ?? 1) * 3600_000;

    let skippedBecauseCorrupt = 0;
    try {
      const corrupt = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM messages
        WHERE tenant_id = ${tenantId} AND payload_raw->>'unset' IS NOT NULL
      `;
      skippedBecauseCorrupt = Number(corrupt?.[0]?.n ?? 0);
    } catch {
      skippedBecauseCorrupt = 0;
    }
    if (skippedBecauseCorrupt > 0 && !opts.force) {
      console.warn(
        `[MEDIA ORPHAN SWEEP] Dibatalkan: ${skippedBecauseCorrupt} pesan masih ber-payload rusak. Jalankan backfill media dulu (atau --force).`
      );
      return { scanned: 0, orphans: 0, deleted: 0, freedBytes: 0, skippedBecauseCorrupt, aborted: true };
    }

    const refs = new Set<string>();
    const refStems = new Set<string>();
    const addRef = (u: unknown) => {
      if (typeof u === 'string' && u.startsWith('/media/')) {
        refs.add(u);
        // Stem dipakai untuk melindungi thumbnail dari HD yang masih dirujuk,
        // termasuk saat ekstensi thumb berbeda (mis. HD .png → thumb .jpg).
        refStems.add(u.replace(/\.\w+$/, '').replace(/_thumb$/, ''));
      }
    };

    try {
      const msgRefs = await prisma.$queryRaw<Array<{ u: string | null }>>`
        SELECT payload_raw->'media'->>'url' AS u FROM messages WHERE tenant_id = ${tenantId}
        UNION SELECT payload_raw->'media'->>'hdUrl' FROM messages WHERE tenant_id = ${tenantId}
        UNION SELECT payload_raw->'media'->>'thumbUrl' FROM messages WHERE tenant_id = ${tenantId}
      `;
      msgRefs.forEach((r) => addRef(r.u));

      const custRefs = await prisma.$queryRaw<Array<{ u: string | null }>>`
        SELECT preferences->>'house_photo_url' AS u FROM customers WHERE tenant_id = ${tenantId}
      `;
      custRefs.forEach((r) => addRef(r.u));

      const tenantRow = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { pricelist_image_url: true },
      });
      addRef(tenantRow?.pricelist_image_url);

      // Referensi di luar pesan/customer: quick reply, settings tenant (QRIS),
      // session data, dan bukti bayar. Tanpa ini, gambar konfigurasi bisa
      // dianggap yatim dan terhapus.
      const extraRefs = await prisma.$queryRaw<Array<{ u: string | null }>>`
        SELECT DISTINCT m[1] AS u FROM (
          SELECT regexp_matches(settings::text, '/media/[^"\\ ]+', 'g') FROM tenants WHERE id = ${tenantId}
          UNION ALL
          SELECT regexp_matches(session_data::text, '/media/[^"\\ ]+', 'g') FROM conversations WHERE tenant_id = ${tenantId}
          UNION ALL
          SELECT regexp_matches(payload::text, '/media/[^"\\ ]+', 'g') FROM reservation_archives WHERE tenant_id = ${tenantId}
          UNION ALL
          SELECT regexp_matches(coalesce(proof_url, ''), '/media/[^"\\ ]+', 'g') FROM reservations WHERE tenant_id = ${tenantId}
          UNION ALL
          SELECT regexp_matches(coalesce(image_url, ''), '/media/[^"\\ ]+', 'g') FROM quick_replies WHERE tenant_id = ${tenantId}
          UNION ALL
          SELECT regexp_matches(preferences::text, '/media/[^"\\ ]+', 'g') FROM customers WHERE tenant_id = ${tenantId}
        ) t(m)
      `;
      extraRefs.forEach((r) => addRef(r.u));
    } catch {
      // DB offline → sweep tidak aman dijalankan
      return { scanned: 0, orphans: 0, deleted: 0, freedBytes: 0, skippedBecauseCorrupt, aborted: true };
    }

    let scanned = 0;
    let orphans = 0;
    let deleted = 0;
    let freedBytes = 0;
    const now = Date.now();

    for (const scope of ['inbound', 'outbound'] as const) {
      const base = tenantMediaBase(scope, tenantId);
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        // HANYA thumbnail yang disapu. HD bisa dipakai konfigurasi lain
        // (quick reply, QRIS, pricelist) yang tidak seluruhnya terlacak di DB;
        // menghapusnya berisiko memutus gambar yang masih dipakai.
        if (!isThumbName(entry.name)) continue;
        scanned++;
        const relUrl = toRelativeUrl(scope, tenantId, entry.name);
        if (refs.has(relUrl)) continue;

        // Thumbnail dari HD yang masih dirujuk pesan WAJIB dipertahankan,
        // meski URL thumbnail-nya sendiri tidak tersimpan di payload.
        if (isThumbName(entry.name)) {
          const stem = relUrl.replace(/\.\w+$/, '').replace(/_thumb$/, '');
          if (refStems.has(stem)) continue;
        }

        const full = path.join(base, entry.name);
        let st: fs.Stats;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        if (now - st.mtimeMs < minAgeMs) continue;
        orphans++;

        if (dryRun) continue;
        try {
          fs.unlinkSync(full);
          deleted++;
          freedBytes += st.size;
        } catch {
          // safe-catch-ok: best-effort temporary file or dir cleanup
        }
      }
    }

    this.mediaUsageCache.delete(tenantId);
    console.log(
      `[MEDIA ORPHAN SWEEP] Tenant ${tenantId} (${dryRun ? 'DRY-RUN' : 'APPLY'}): scanned=${scanned} orphans=${orphans} deleted=${deleted} freed=${(freedBytes / (1024 * 1024)).toFixed(1)} MB`
    );
    return { scanned, orphans, deleted, freedBytes, skippedBecauseCorrupt };
  }

  /**
   * URL publik absolut untuk media (dibutuhkan WABA/Meta fetch).
   * Kembalikan null bila PUBLIC_BASE_URL tidak dikonfigurasi.
   */
  public getPublicMediaUrl(relativeUrl: string): string | null {
    const base = process.env.PUBLIC_BASE_URL;
    if (!base || !relativeUrl) return null;
    return `${base.replace(/\/$/, '')}${relativeUrl}`;
  }

  private decodeBase64(data: string): Buffer {
    const cleaned = data.includes(',') ? data.split(',')[1] : data;
    return Buffer.from(cleaned, 'base64');
  }
}

// Mengembalikan daftar tenant yang memiliki folder media di storage (best-effort).
export async function getAllTenantIds(): Promise<string[]> {
  try {
    const rows = await (await import('../db/client')).prisma.tenant.findMany({ select: { id: true } });
    if (rows.length > 0) return rows.map((r) => r.id);
  } catch (_scErr2) {
    logBestEffortError('media.tenant_findMany', _scErr2);
  }
  return [DEFAULT_TENANT_ID];
}

export const mediaService = new MediaService();
