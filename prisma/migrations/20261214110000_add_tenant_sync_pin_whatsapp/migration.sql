-- Sinkronisasi pin percakapan ke WhatsApp via WAHA App State (fitur opt-in per tenant).
-- Default false: pin tetap internal (DB + SSE) sampai admin mengaktifkannya secara eksplisit.
-- Lihat docs/KNOWN_ISSUES.md #387 untuk analisis risiko App State.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "sync_pin_to_whatsapp" BOOLEAN NOT NULL DEFAULT false;
