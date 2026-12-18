/**
 * Konfigurasi kode tracking klik iklan (kanonis lintas layer).
 *
 * Jendela klaim: pesan `[CODE]` dari WhatsApp boleh tiba sampai 30 hari
 * setelah klik dibuat (`expires_at`), dan cron melepas kode klik yang
 * ditinggalkan setelah umur ini (barisnya dipertahankan agar denominator
 * funnel tidak bias). Sebelum 2026-12-18 nilainya 7 hari + hard-delete,
 * yang menghilangkan bukti abandonment dan membuat funnel klik tampak
 * "100% terpasang" secara keliru (audit Fase 0, 2026-12-18).
 */
export const TRACKING_CODE_CLAIM_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
