// API Client wrapper for sending requests to Fastify admin routes
//
// Catatan kontrak error: setiap `catch` kosong di modul ini adalah operasi cache
// sessionStorage (baca/tulis/bersihkan). Cache hanya mempercepat, tidak pernah
// menjadi sumber kebenaran; browser boleh memblokir penyimpanan dan permintaan
// jaringan tetap berjalan normal. Kegagalan cache tidak boleh muncul sebagai
// pesan ke staf.

/** Query params untuk log atribusi klik iklan Meta (GET /api/admin/debug/meta-clicks). */
export interface MetaClicksParams {
  page?: number | string;
  pageSize?: number | string;
  search?: string;
  status?: 'all' | 'matched' | 'unmatched';
  utmCampaign?: string;
  startDate?: string;
  endDate?: string;
}

/** Rentang tanggal default backend bila tidak diisi: 30 hari terakhir. */
export function fetchMetaClicks<T = any>(params: MetaClicksParams = {}): Promise<T> {
  const q = new URLSearchParams();
  if (params.page !== undefined) q.set('page', String(params.page));
  if (params.pageSize !== undefined) q.set('pageSize', String(params.pageSize));
  if (params.search) q.set('search', params.search);
  if (params.status && params.status !== 'all') q.set('status', params.status);
  if (params.utmCampaign) q.set('utmCampaign', params.utmCampaign);
  if (params.startDate) q.set('startDate', params.startDate);
  if (params.endDate) q.set('endDate', params.endDate);
  const qs = q.toString();
  return apiRequest(`/api/admin/debug/meta-clicks${qs ? `?${qs}` : ''}`);
}

/** Satu titik sebaran pelanggan untuk peta geografis. */
export interface MapPoint {
  id: string;
  name?: string | null;
  phone: string;
  lat: number;
  lng: number;
  kota?: string | null;
  kecamatan?: string | null;
  kelurahan?: string | null;
  status: string;
  is_mql: boolean;
  /** True bila pelanggan memiliki reservasi aktif (bukan cancelled/rejected). */
  has_reservation?: boolean;
  is_out_of_coverage: boolean;
  distance_km?: number | null;
  /** True bila koordinat adalah sentroid estimasi wilayah (bukan GPS presisi). */
  is_estimated_centroid?: boolean;
  /** Sumber koordinat: gps_pin | estimated_area | manual_staff (bisa null untuk data lama). */
  location_source?: 'gps_pin' | 'estimated_area' | 'manual_staff' | null;
}

/** Metadata basecamp klinik (tenant-aware) untuk marker & radius jangkauan. */
export interface ClinicMapMeta {
  lat: number;
  lng: number;
  name: string;
  maxCoverageKm: number;
  rings: number[];
}

/** Titik sebaran pelanggan untuk peta (GET /api/admin/customers/map-points). */
export function fetchCustomerMapPoints(
  kota?: string,
  scope?: 'all',
  opts: { fresh?: boolean } = {}
): Promise<{ success: boolean; points: MapPoint[]; total: number; clinic?: ClinicMapMeta }> {
  const q = new URLSearchParams();
  if (kota) q.set('kota', kota);
  if (scope) q.set('scope', scope);
  const qs = q.toString();
  const url = `/api/admin/customers/map-points${qs ? `?${qs}` : ''}`;
  return opts.fresh
    ? refreshApi(url, { timeoutMs: 15000 })
    : apiRequest(url, { timeoutMs: 15000 });
}

/** Ringkasan KPI atribusi & kesehatan CAPI (GET /api/admin/debug/meta-summary). */
export function fetchMetaSummary<T = any>(params: { startDate?: string; endDate?: string; utmCampaign?: string; search?: string } = {}): Promise<T> {
  const q = new URLSearchParams();
  if (params.startDate) q.set('startDate', params.startDate);
  if (params.endDate) q.set('endDate', params.endDate);
  if (params.utmCampaign) q.set('utmCampaign', params.utmCampaign);
  if (params.search) q.set('search', params.search);
  const qs = q.toString();
  return apiRequest(`/api/admin/debug/meta-summary${qs ? `?${qs}` : ''}`);
}

/**
 * Laporan performa Meta Ads to Sales (CAC/LTV, funnel, kanal, journey, leakage).
 * (GET /api/admin/meta-performance) — bukan di bawah `/debug` agar advertiser bisa
 * diberi akses baca via seed role_api_scopes.
 */
export function fetchMetaPerformance<T = any>(params: { startDate?: string; endDate?: string; spend?: number } = {}): Promise<T> {
  const q = new URLSearchParams();
  if (params.startDate) q.set('startDate', params.startDate);
  if (params.endDate) q.set('endDate', params.endDate);
  if (params.spend !== undefined && params.spend !== null) q.set('spend', String(params.spend));
  const qs = q.toString();
  return apiRequest(`/api/admin/meta-performance${qs ? `?${qs}` : ''}`);
}

export function fetchMetaPerformanceSettings<T = any>(): Promise<T> {
  return apiRequest('/api/admin/meta-performance/settings');
}

export function updateMetaPerformanceSettings<T = any>(data: {
  monthlySpends?: Record<string, { lpwa?: number; ctwa?: number }>;
  grossMarginPct?: number;
  minSampleThreshold?: number;
  cohortStartMonth?: string | null;
  excludedCohortMonths?: string[];
  dailySlotsPerTherapist?: number | null;
}): Promise<T> {
  return apiRequest('/api/admin/meta-performance/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export interface CtwaCatcher {
  id: string;
  tenant_id: string;
  campaign_name: string;
  source: string;
  medium: string;
  greetings: string[];
  anchor_keywords: string[];
  similarity_threshold: number;
  is_active: boolean;
  notes: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface CtwaCatcherInput {
  campaign_name: string;
  source?: string;
  medium?: string;
  greetings: string[];
  anchor_keywords?: string[];
  similarity_threshold?: number;
  is_active?: boolean;
  notes?: string | null;
}

/** Daftar kampanye CTWA Greeting Catcher (GET /api/admin/ctwa-catchers). */
export function fetchCtwaCatchers<T = any>(): Promise<T> {
  return apiRequest('/api/admin/ctwa-catchers', { forceFresh: true });
}

export function createCtwaCatcher<T = any>(data: CtwaCatcherInput): Promise<T> {
  return apiRequest('/api/admin/ctwa-catchers', { method: 'POST', body: JSON.stringify(data) });
}

export function updateCtwaCatcher<T = any>(id: string, data: Partial<CtwaCatcherInput>): Promise<T> {
  return apiRequest(`/api/admin/ctwa-catchers/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) });
}

export function deleteCtwaCatcher<T = any>(id: string): Promise<T> {
  return apiRequest(`/api/admin/ctwa-catchers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Dry-run simulator: uji teks terhadap seluruh catcher aktif (POST /api/admin/ctwa-catchers/test). */
export function testCtwaCatcherSimulator<T = any>(text: string): Promise<T> {
  return apiRequest('/api/admin/ctwa-catchers/test', { method: 'POST', body: JSON.stringify({ text }) });
}

/** Live test koneksi Meta CAPI (POST /api/admin/debug/meta-capi-test). */
export function testCapiEvent<T = any>(body: {
  eventName?: string;
  value?: number;
  currency?: string;
  testEventCode?: string;
}): Promise<T> {
  return apiRequest('/api/admin/debug/meta-capi-test', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Kirim manual event CAPI dengan nomor HP dan data customer (POST /api/admin/debug/meta-manual-send). */
export function sendManualCapiEvent<T = any>(body: {
  phone: string;
  name?: string;
  treatment?: string;
  eventName: string;
  value?: number;
  currency?: string;
  testEventCode?: string;
}): Promise<T> {
  return apiRequest('/api/admin/debug/meta-manual-send', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Riwayat manual event yang dikirimkan (GET /api/admin/debug/meta-manual-history). */
export function fetchManualCapiHistory<T = any>(): Promise<T> {
  return apiRequest('/api/admin/debug/meta-manual-history');
}

/** Cek status kesehatan Meta Pixel & CSP Landing (GET /api/admin/debug/meta-pixel-health). */
export function fetchMetaPixelHealth<T = any>(): Promise<T> {
  return apiRequest('/api/admin/debug/meta-pixel-health');
}

interface CacheEntry<T = any> {
  data: T;
  timestamp: number;
  ttlMs: number;
}

const memoryApiCache = new Map<string, CacheEntry>();

export function clearApiCache(prefix?: string) {
  if (!prefix) {
    memoryApiCache.clear();
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith('apiCache:')) sessionStorage.removeItem(key);
      }
    } catch {}
    return;
  }
  for (const key of memoryApiCache.keys()) {
    if (key.startsWith(prefix) || key.includes(prefix)) {
      memoryApiCache.delete(key);
    }
  }
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('apiCache:') && (key.includes(prefix) || key.startsWith(`apiCache:${prefix}`))) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {}
}

export function getCachedApiResponse<T = any>(endpoint: string, opts: { allowStale?: boolean } = {}): T | null {
  const url = endpoint.startsWith('/') ? endpoint : `/api/admin/${endpoint}`;
  const entry = memoryApiCache.get(url) || (() => {
    try {
      const raw = sessionStorage.getItem(`apiCache:${url}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.data) {
          memoryApiCache.set(url, parsed);
          return parsed;
        }
      }
    } catch {}
    return null;
  })();
  if (!entry) return null;
  // TTL-aware: entri kedaluwarsa HARAM disajikan untuk hidrasi awal. Hanya
  // fallback saat jaringan gagal (allowStale) yang boleh memakai data basi.
  if (!opts.allowStale && typeof entry.ttlMs === 'number' && entry.ttlMs > 0) {
    const age = Date.now() - entry.timestamp;
    if (age >= entry.ttlMs) return null;
  }
  return entry.data as T;
}

/**
 * Hard refresh: buang entri cache endpoint ini (memory + sessionStorage) lalu
 * fetch ulang dengan `forceFresh`. Primitive terpusat untuk semua tombol
 * "Reload/Refresh" admin agar TIDAK pernah menyajikan cache 15s saat admin
 * sengaja menyegarkan data.
 */
export async function refreshApi<T = any>(
  endpoint: string,
  options: RequestInit & { timeoutMs?: number; ttlMs?: number } = {}
): Promise<T> {
  const url = endpoint.startsWith('/') ? endpoint : `/api/admin/${endpoint}`;
  clearApiCache(url);
  return apiRequest<T>(url, { ...options, forceFresh: true });
}

/**
 * AUDIT FASE 0: normalisasi payload error backend.
 * Backend dapat mengirim `error` sebagai string ATAU objek `{ code, message }`.
 * Tanpa normalisasi, `new Error({...})` menghasilkan "[object Object]" sehingga
 * admin tidak pernah tahu alasan sebenarnya (WABA window, cut-off, sandbox, dll).
 */
export function extractApiErrorPayload(errorData: any): { message?: string; code?: string } {
  const nested = errorData?.error && typeof errorData.error === 'object' ? errorData.error : null;
  const stringError = typeof errorData?.error === 'string' ? errorData.error : null;
  return {
    message: errorData?.message || nested?.message || stringError || undefined,
    code: nested?.code || stringError || errorData?.code || undefined,
  };
}

// Cfg-015: tenant dashboard diambil dari user terautentikasi, bukan hardcode.
function resolveTenantHeader(): string | null {
  try {
    const raw = localStorage.getItem('last_auth_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const id = parsed?.tenantId;
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export async function apiFetchRaw(
  endpoint: string,
  options: RequestInit = {}
): Promise<Response> {
  const url = endpoint.startsWith('/') ? endpoint : `/api/admin/${endpoint}`;
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  // Samakan kontrak dengan apiRequest: tenant terautentikasi + cookie sesi.
  if (!headers['x-tenant-id'] && !headers['X-Tenant-Id']) {
    const tenantId = resolveTenantHeader();
    if (tenantId) headers['x-tenant-id'] = tenantId;
  }
  return fetch(url, { ...options, headers, credentials: 'include', cache: 'no-store' });
}

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit & { timeoutMs?: number; useCache?: boolean; ttlMs?: number; forceFresh?: boolean; retryCount?: number; keepalive?: boolean } = {}
): Promise<T> {
  const url = endpoint.startsWith('/') ? endpoint : `/api/admin/${endpoint}`;
  const method = (options.method || 'GET').toUpperCase();
  const isGet = method === 'GET';

  // Invalidate cache on write operations
  if (!isGet) {
    clearApiCache();
  }

  // SWR Cache check for GET requests: Instant 0ms response
  const shouldCache = options.useCache !== false && isGet;
  const ttlMs = options.ttlMs ?? 15000; // 15s default freshness

  if (shouldCache && !options.forceFresh) {
    let cached = memoryApiCache.get(url);
    if (!cached) {
      try {
        const raw = sessionStorage.getItem(`apiCache:${url}`);
        if (raw) {
          cached = JSON.parse(raw);
          if (cached) memoryApiCache.set(url, cached);
        }
      } catch {}
    }
    if (cached && Date.now() - cached.timestamp < (cached.ttlMs || ttlMs)) {
      return cached.data as T;
    }
  }

  const timeoutMs = options.timeoutMs ?? (options.keepalive ? 60000 : (isGet ? 10000 : 15000)); // 60s untuk background keepalive (OTW)
  const needsJsonBody = ['POST', 'PUT', 'PATCH'].includes(method);
  
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };

  // SEC-AUDIT-09: header anti-CSRF wajib untuk request state-changing berbasis
  // cookie. Cross-site form tidak bisa menetapkan header ini; fetch lintas-origin
  // memicu preflight CORS yang ditolak server.
  if (!isGet && !headers['X-Requested-With'] && !headers['x-requested-with']) {
    headers['X-Requested-With'] = 'XMLHttpRequest';
  }

  // Tenant-aware header untuk admin requests (Cfg-015): pakai tenant user
  // terautentikasi; bila belum login, biarkan server memakai default/resolusi sesi.
  if (!headers['x-tenant-id'] && !headers['X-Tenant-Id']) {
    const tenantId = resolveTenantHeader();
    if (tenantId) headers['x-tenant-id'] = tenantId;
  }

  let body = options.body;
  if (needsJsonBody && body === undefined && !headers['Content-Type']) {
    body = JSON.stringify({});
    headers['Content-Type'] = 'application/json';
  } else if (body !== undefined && body !== null) {
    if (typeof body === 'object' && !(body instanceof FormData) && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
      body = JSON.stringify(body);
    }
    if (!headers['Content-Type'] && !(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  // Jika caller mengirimkan signal sendiri, hubungkan dengan timeout abort controller
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  const mergedOptions: RequestInit = {
    ...options,
    keepalive: options.keepalive,
    cache: (options as any).cache ?? 'no-store',
    credentials: 'include',
    headers,
    signal: controller.signal,
    ...(body !== undefined ? { body } : {}),
  };

  try {
    const response = await fetch(url, mergedOptions);
    clearTimeout(timeoutId);

    if (!response.ok) {
      let errorMsg = 'API request failed';
      let errorCode: string | undefined = undefined;
      let existingReservation: any = undefined;
      let rawErrorData: any = undefined;
      try {
        const errorData = await response.json();
        rawErrorData = errorData;
        // AUDIT FASE 0: beberapa endpoint mengirim `error` sebagai OBJEK
        // ({ code, message }). Tanpa ekstraksi ini, `new Error(obj)` menghasilkan
        // pesan "[object Object]" dan admin tidak tahu penyebab kegagalan.
        const parsedError = extractApiErrorPayload(errorData);
        errorMsg = parsedError.message || errorMsg;
        errorCode = parsedError.code;
        existingReservation = errorData.existingReservation;
      } catch (_) {}
      const error = new Error(errorMsg) as Error & { status?: number; code?: string; existingReservation?: any; data?: any };
      error.status = response.status;
      error.code = errorCode;
      error.existingReservation = existingReservation;
      error.data = rawErrorData;
      throw error;
    }

    const data = await response.json();
    if (shouldCache) {
      const cacheObj = {
        data,
        timestamp: Date.now(),
        ttlMs,
      };
      memoryApiCache.set(url, cacheObj);
      try {
        sessionStorage.setItem(`apiCache:${url}`, JSON.stringify(cacheObj));
      } catch {}
    }
    return data;
  } catch (err: any) {
    clearTimeout(timeoutId);

    // Auto-retry 1x on network transient abort / failure sebelum fallback ke cache lama
    const retries = options.retryCount ?? 0;
    if (retries < 1 && isGet && (err.name === 'AbortError' || err.message?.includes('Failed to fetch') || err.message?.includes('NetworkError'))) {
      try {
        return await apiRequest<T>(endpoint, { ...options, retryCount: retries + 1, timeoutMs: 12000 });
      } catch (retryErr) {
        // Lanjutkan ke stale fallback jika retry juga gagal
      }
    }

    // Stale-While-Revalidate Fallback: Jika koneksi drop di jalan, gunakan data cache yang ada
    if (isGet) {
      const fallbackCache = getCachedApiResponse<T>(url, { allowStale: true });
      if (fallbackCache) {
        console.warn(`[API] Serving stale cached response for ${url} due to network timeout.`);
        return fallbackCache;
      }
    }

    if (err.name === 'AbortError') {
      throw new Error(`Koneksi internet lambat (Timeout ${Math.round(timeoutMs / 1000)}s). Silakan coba lagi.`);
    }
    throw err;
  }
}
