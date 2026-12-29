import React, { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { TelegramIntegration } from './TelegramIntegration';
import { MediaRetentionPanel } from '../../components/settings/MediaRetentionPanel';
import { apiRequest } from '../../services/api';
import { useUiFeedback } from '../../components/common/UiFeedback';
import { ErrorState } from '../../components/ui/StateViews';
import { useAnySettingsDirty, useReportDirty } from '../../components/settings/settingsDirtyStore';
import { useDirtyGuard, useSnapshotDirty } from '../../hooks/useDirtyGuard';
import { BRAND } from '../../config/brand';
import { WhatsAppProviderPanel } from '../../components/settings/WhatsAppProviderPanel';
import { AiModelSettingsPanel } from '../../components/settings/AiModelSettingsPanel';
import { AiRouterPanel } from '../../components/settings/AiRouterPanel';
import { MetaCapiPanel } from '../../components/settings/MetaCapiPanel';
import { MqlSettingsPanel } from '../../components/settings/MqlSettingsPanel';
import { InstallAppPanel } from '../../components/settings/InstallAppPanel';
import { AppearancePanel } from '../../components/settings/AppearancePanel';
import { DailyReportPanel } from '../../components/settings/DailyReportPanel';
import { GoogleIntegrationPanel } from '../../components/settings/GoogleIntegrationPanel';
import { PaymentInfoPanel } from '../../components/settings/PaymentInfoPanel';
import { PricelistPromoPanel } from '../../components/settings/PricelistPromoPanel';
import { DelayWatchdogSettingsPanel } from '../../components/settings/DelayWatchdogSettingsPanel';
import { LoyaltySettingsPanel } from '../../components/loyalty/LoyaltySettingsPanel';
import { ToggleSwitch } from '../../components/common/ToggleSwitch';

// Mask penanda token CAPI sudah ter-input (token asli tidak pernah disimpan di UI/state)
const CAPI_TOKEN_MASK = '••••••••••••••••••••••••••••••••';

import { 
  Settings as SettingsIcon, 
  MapPin, 
  Truck, 
  Clock, 
  Volume2, 
  ShieldCheck, 
  Check, 
  AlertTriangle,
  Map,
  Plus,
  Trash,
  MessageCircle,
  RefreshCw,
  KeyRound,
  FileCheck,
  FileX,
  Save,
  BarChart3,
  QrCode,
  Play,
  Power,
  Image as ImageIcon,
  Layers,
  Cloud,
  Smartphone,
  ArrowRight,
  ExternalLink
} from 'lucide-react';

export const Settings: React.FC = () => {
  const { toast, confirm } = useUiFeedback();
  const [searchParams, setSearchParams] = useSearchParams();
  const subTab = searchParams.get('tab');
  const settingsDirty = useAnySettingsDirty();
  useDirtyGuard(settingsDirty, 'Pengaturan belum disimpan');
  const [globalBotActive, setGlobalBotActive] = useState(true);
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeCategory, setActiveCategory] = useState<'ALL' | 'CHANNEL_AI' | 'META_MARKETING' | 'INTEGRATION_REPORTS' | 'APP_OPS'>('ALL');

  /**
   * Panel Settings di-render bersyarat per kategori. Tanpa konfirmasi ini,
   * menekan kategori lain membuang draft yang belum disimpan tanpa jejak.
   */
  const requestCategoryChange = async (next: typeof activeCategory) => {
    if (next === activeCategory) return;
    if (settingsDirty) {
      const ok = await confirm({
        title: 'Perubahan belum disimpan',
        message: 'Pindah kategori menutup panel yang sedang diubah, dan draft di dalamnya hilang.',
        confirmText: 'Buang & pindah',
        cancelText: 'Tetap di sini',
        danger: true,
      });
      if (!ok) return;
    }
    setActiveCategory(next);
  };

  
  // Coordinates & branch picker (persisted locally)
  const [lat, setLat] = useState(-7.2758);
  const [lng, setLng] = useState(112.7913);
  const [branchName, setBranchName] = useState(`${BRAND.businessName}: Mulyosari`);

  // Tiering Ongkir (persisted locally)
  const [ongkirTiers, setOngkirTiers] = useState<Array<{ id: number; maxDist: number; fee: number; promoDiscount: number }>>([
    { id: 1, maxDist: 3, fee: 10000, promoDiscount: 0 },
    { id: 2, maxDist: 7, fee: 20000, promoDiscount: 0 },
    { id: 3, maxDist: 15, fee: 35000, promoDiscount: 0 },
  ]);

  // Broadcast campaign input
  const [broadcastText, setBroadcastText] = useState('');
  const [randomDelay, setRandomDelay] = useState(15); // in seconds
  const [quietHoursStart, setQuietHoursStart] = useState('21:00');
  const [quietHoursEnd, setQuietHoursEnd] = useState('08:00');

  // WhatsApp Provider (Fase 5)
  const [provider, setProvider] = useState<'WAHA' | 'WABA'>('WAHA');
  const [wahaStatus, setWahaStatus] = useState('UNKNOWN');
  const [wahaSessionId, setWahaSessionId] = useState('default');
  const [wabaConfigured, setWabaConfigured] = useState(false);
  const [wabaPhoneNumberId, setWabaPhoneNumberId] = useState('');
  const [wabaBusinessAccountId, setWabaBusinessAccountId] = useState('');
  const [wabaAccessToken, setWabaAccessToken] = useState('');
  const [wabaWebhookVerifyToken, setWabaWebhookVerifyToken] = useState('');
  const [wabaTemplates, setWabaTemplates] = useState<Array<{
    type: string; variant: number; templateName: string; category: string; status: string; isActive: boolean; isDefault: boolean;
  }>>([]);
  const [savingProvider, setSavingProvider] = useState(false);
  const [providerTab, setProviderTab] = useState<'WAHA' | 'WABA'>('WAHA');
  const [wahaOutboundCutoff, setWahaOutboundCutoff] = useState(false);
  const [syncPinToWhatsApp, setSyncPinToWhatsApp] = useState(false);
  const [togglingSyncPin, setTogglingSyncPin] = useState(false);
  const [syncFavoritesToWhatsApp, setSyncFavoritesToWhatsApp] = useState(false);
  const [togglingSyncFavorites, setTogglingSyncFavorites] = useState(false);
  const [togglingCutoff, setTogglingCutoff] = useState(false);

  // Fitur 1: Konek WhatsApp via QR (Admin UI)
  const [qrData, setQrData] = useState<{ mimetype: string; data: string } | null>(null);
  const [qrStatus, setQrStatus] = useState('UNKNOWN');
  const [qrMessage, setQrMessage] = useState('');
  const [loadingQr, setLoadingQr] = useState(false);
  const [startingSession, setStartingSession] = useState(false);
  const [resettingSession, setResettingSession] = useState(false);
  const qrStatusRef = useRef('UNKNOWN');

  // AI Rollout Scope (AI hanya untuk customer baru)
  const [aiScope, setAiScope] = useState<'NEW_ONLY' | 'ALL'>('NEW_ONLY');
  const [aiScopeCutoffAt, setAiScopeCutoffAt] = useState('');
  const [legacyBypassBot, setLegacyBypassBot] = useState(true);
  const [repeatPatientBypassBot, setRepeatPatientBypassBot] = useState(true);
  const [aiScopeSummary, setAiScopeSummary] = useState<{
    totalCustomers: number;
    newCustomers: number;
    legacyCustomers: number;
    silencedByScope: number;
  }>({ totalCustomers: 0, newCustomers: 0, legacyCustomers: 0, silencedByScope: 0 });
  const [savingAiScope, setSavingAiScope] = useState(false);

  // Meta Pixel & CAPI (konversi iklan — berlaku semua provider WAHA/WABA)
  const [metaPixelId, setMetaPixelId] = useState('');
  const [capiAccessToken, setCapiAccessToken] = useState('');
  const [capiConfigured, setCapiConfigured] = useState(false);
  const [capiSource, setCapiSource] = useState('none');
  const [savingCapi, setSavingCapi] = useState(false);

  // MQL Automation Settings
  const [mqlThresholdBubbles, setMqlThresholdBubbles] = useState<number>(5);
  const [mqlAutoLeadEnabled, setMqlAutoLeadEnabled] = useState<boolean>(true);
  const [savingMql, setSavingMql] = useState(false);

  // Moderasi Event Purchase Meta CAPI (Outlier Filter Queue)
  const [autoSendPurchaseCapi, setAutoSendPurchaseCapi] = useState<boolean>(false);
  const [savingPurchaseModeration, setSavingPurchaseModeration] = useState(false);

  // Live Chat Media retention (per-tenant, hari)
  const [mediaRetentionDays, setMediaRetentionDays] = useState<string>('30');
  const [mediaEnvFallbackDays, setMediaEnvFallbackDays] = useState<number>(30);
  const [savingMediaRetention, setSavingMediaRetention] = useState(false);

  // Gambar Pricelist (per-tenant)
  const [pricelistImageUrl, setPricelistImageUrl] = useState<string>('');

  /**
   * Panel yang dikendalikan dari halaman ini (WABA, Meta CAPI, MQL, retensi media)
   * menyimpan draft di state Settings, bukan di dalam panelnya. Karena itu draft
   * tersebut ikut dilaporkan agar perpindahan kategori tidak membuang isian.
   * Nilai bertopeng (token) dikecualikan supaya tidak memicu peringatan palsu.
   */
  const { dirty: inlineDraftDirty, resetBaseline: resetInlineDraftBaseline } = useSnapshotDirty(
    [
      wabaPhoneNumberId,
      wabaBusinessAccountId,
      wabaWebhookVerifyToken,
      metaPixelId,
      mqlThresholdBubbles,
      mqlAutoLeadEnabled,
      mediaRetentionDays,
    ],
    !loading
  );
  useReportDirty(inlineDraftDirty);

  const loadMediaRetention = async () => {
    try {
      const res = await apiRequest('/api/admin/settings/media');
      const d = res?.data;
      if (d) {
        if (d.tenantMediaRetentionDays != null) {
          setMediaRetentionDays(String(d.tenantMediaRetentionDays));
        }
        if (d.envFallbackRetentionDays != null) setMediaEnvFallbackDays(d.envFallbackRetentionDays);
      }
    } catch (e) {
      console.warn('Failed to load media retention settings:', e);
    }
  };

  const handleSaveMediaRetention = async () => {
    setSavingMediaRetention(true);
    try {
      const val = parseInt(mediaRetentionDays, 10);
      if (!Number.isFinite(val) || val < 1 || val > 3650) {
        toast('Retensi media harus angka 1-3650 (hari).', 'error');
        return;
      }
      const res = await apiRequest('/api/admin/settings/media', {
        method: 'PUT',
        body: JSON.stringify({ mediaRetentionDays: val }),
      });
      if (res && res.success) {
        toast(res.message || 'Retensi media Live Chat tersimpan.', 'success');
        await loadMediaRetention();
        resetInlineDraftBaseline();
      }
    } catch (err: any) {
      toast(`Gagal menyimpan retensi media: ${err.message}`, 'error');
    } finally {
      setSavingMediaRetention(false);
    }
  };


  const loadPricelistImage = async () => {
    try {
      const res = await apiRequest('/api/admin/settings/pricelist-image');
      const d = res?.data;
      if (d && d.pricelistImageUrl) {
        setPricelistImageUrl(d.pricelistImageUrl);
      }
    } catch (e) {
      console.warn('Failed to load pricelist image settings:', e);
    }
  };


  const loadMqlSettings = async () => {
    try {
      const res = await apiRequest('/api/admin/settings/mql');
      if (res && res.data) {
        setMqlThresholdBubbles(res.data.mqlThresholdBubbles ?? 5);
        setMqlAutoLeadEnabled(res.data.mqlAutoLeadEnabled ?? true);
      }
    } catch (e) {
      console.warn('Failed to load MQL settings:', e);
    }
  };

  const handleSaveMqlSettings = async () => {
    setSavingMql(true);
    try {
      const res = await apiRequest('/api/admin/settings/mql', {
        method: 'PUT',
        body: JSON.stringify({
          mqlThresholdBubbles: Number(mqlThresholdBubbles),
          mqlAutoLeadEnabled,
        }),
      });
      if (res && res.success) {
        toast('Pengaturan MQL & Trigger Event Lead berhasil disimpan.', 'success');
        resetInlineDraftBaseline();
      }
    } catch (err: any) {
      toast(`Gagal menyimpan MQL settings: ${err.message}`, 'error');
    } finally {
      setSavingMql(false);
    }
  };

  const loadPurchaseModeration = async () => {
    try {
      const res = await apiRequest('/api/admin/purchase-moderation');
      if (res && res.data && typeof res.data.autoSendPurchaseCapi === 'boolean') {
        setAutoSendPurchaseCapi(res.data.autoSendPurchaseCapi);
      }
    } catch (e) {
      console.warn('Failed to load purchase moderation settings:', e);
    }
  };

  const handleSavePurchaseModeration = async (val: boolean) => {
    setSavingPurchaseModeration(true);
    try {
      const res = await apiRequest('/api/admin/purchase-moderation', {
        method: 'PATCH',
        body: JSON.stringify({ autoSendPurchaseCapi: val }),
      });
      if (res && res.success) {
        setAutoSendPurchaseCapi(val);
        toast(
          val
            ? 'Auto-send Purchase CAPI aktif. Semua event pembayaran dikirim langsung ke Meta.'
            : 'Moderasi manual aktif. Event pembayaran ditahan di Meta CAPI Queue untuk review admin.',
          'success'
        );
      }
    } catch (err: any) {
      toast(`Gagal menyimpan pengaturan moderasi: ${err.message}`, 'error');
    } finally {
      setSavingPurchaseModeration(false);
    }
  };

  const [metaPurchasePolicy, setMetaPurchasePolicy] = useState<string>('DUAL_EVENT');
  const [savingPurchasePolicy, setSavingPurchasePolicy] = useState(false);

  const loadMetaPurchasePolicy = async () => {
    try {
      const res = await apiRequest('/api/admin/settings/meta-purchase-policy');
      if (res && res.data && res.data.policy) {
        setMetaPurchasePolicy(res.data.policy);
      }
    } catch (e) {
      console.warn('Failed to load Meta Purchase Policy:', e);
    }
  };

  const handleSavePurchasePolicy = async (val: string) => {
    setSavingPurchasePolicy(true);
    try {
      const res = await apiRequest('/api/admin/settings/meta-purchase-policy', {
        method: 'PUT',
        body: JSON.stringify({ policy: val }),
      });
      if (res && res.success) {
        setMetaPurchasePolicy(val);
        toast('Kebijakan Meta Purchase CAPI berhasil disimpan.', 'success');
      }
    } catch (err: any) {
      toast(`Gagal menyimpan kebijakan CAPI: ${err.message}`, 'error');
    } finally {
      setSavingPurchasePolicy(false);
    }
  };

  useEffect(() => {
    async function loadSettings() {
      try {
        const [
          data,
          tiersRes,
          , // provider
          , // qr
          , // aiScope
          , // capi
          , // mql
          , // media
          , // purchaseModeration
        ] = await Promise.all([
          apiRequest('/api/admin/settings', { forceFresh: true, useCache: false } as any),
          apiRequest('/api/admin/delivery-tiers'),
          loadWhatsAppProvider(),
          loadQr(),
          loadAiScopeConfig(),
          loadCapiConfig(),
          loadMqlSettings(),
          loadMediaRetention(),
          loadPricelistImage(),
          loadPurchaseModeration(),
          loadMetaPurchasePolicy(),
        ]);

        if (data) {
          setGlobalBotActive(data.globalBotActive);
        }

        // Load branch from localStorage if available
        const localBranch = localStorage.getItem('kala_branch_settings');
        if (localBranch) {
          const parsed = JSON.parse(localBranch);
          setLat(parsed.lat);
          setLng(parsed.lng);
          setBranchName(parsed.name);
        }

        const list = Array.isArray(tiersRes) ? tiersRes : (tiersRes?.data || []);
        if (list.length > 0) {
          setOngkirTiers(list);
        }
      } catch (err) {
        console.warn('Failed to load global chatbot settings:', err);
        setSettingsLoadError(
          err instanceof Error ? err.message : 'Gagal memuat pengaturan dari server.'
        );
      } finally {
        setLoading(false);
      }
    }
    loadSettings();
  }, []);

  const loadAiScopeConfig = async () => {
    try {
      const res = await apiRequest('/api/admin/ai-rollout-scope');
      const d = res?.data;
      if (d) {
        setAiScope(d.ai_customer_scope === 'ALL' ? 'ALL' : 'NEW_ONLY');
        setLegacyBypassBot(d.legacy_bypass_bot !== false);
        setRepeatPatientBypassBot(d.repeat_patient_bypass_bot !== false);
        if (d.ai_scope_cutoff_at) {
          const dt = new Date(d.ai_scope_cutoff_at);
          const y = dt.getFullYear();
          const m = String(dt.getMonth() + 1).padStart(2, '0');
          const day = String(dt.getDate()).padStart(2, '0');
          setAiScopeCutoffAt(`${y}-${m}-${day}`);
        }
      }
      if (res?.summary) setAiScopeSummary(res.summary);
    } catch (err) {
      console.warn('Failed to load AI Rollout Scope config:', err);
    }
  };

  const handleUpdateAiScope = async (
    newScope?: 'NEW_ONLY' | 'ALL',
    newCutoffDate?: string,
    newLegacyBypass?: boolean,
    newRepeatBypass?: boolean
  ) => {
    const targetScope = newScope !== undefined ? newScope : aiScope;
    const targetCutoff = newCutoffDate !== undefined ? newCutoffDate : aiScopeCutoffAt;
    const targetLegacyBypass = newLegacyBypass !== undefined ? newLegacyBypass : legacyBypassBot;
    const targetRepeatBypass = newRepeatBypass !== undefined ? newRepeatBypass : repeatPatientBypassBot;

    if (newScope !== undefined) setAiScope(newScope);
    if (newCutoffDate !== undefined) setAiScopeCutoffAt(newCutoffDate);
    if (newLegacyBypass !== undefined) setLegacyBypassBot(newLegacyBypass);
    if (newRepeatBypass !== undefined) setRepeatPatientBypassBot(newRepeatBypass);

    setSavingAiScope(true);
    try {
      const body: any = {
        aiCustomerScope: targetScope,
        legacyBypassBot: targetLegacyBypass,
        repeatPatientBypassBot: targetRepeatBypass,
      };
      if (targetCutoff) {
        const dt = new Date(`${targetCutoff}T00:00:00`);
        if (!isNaN(dt.getTime())) {
          body.aiScopeCutoffAt = dt.toISOString();
        }
      }
      const res = await apiRequest('/api/admin/ai-rollout-scope', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      const d = res?.data;
      if (d?.ai_scope_cutoff_at) {
        const dt = new Date(d.ai_scope_cutoff_at);
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const day = String(dt.getDate()).padStart(2, '0');
        setAiScopeCutoffAt(`${y}-${m}-${day}`);
      }
      if (d?.legacy_bypass_bot !== undefined) setLegacyBypassBot(d.legacy_bypass_bot);
      if (d?.repeat_patient_bypass_bot !== undefined) setRepeatPatientBypassBot(d.repeat_patient_bypass_bot);
      if (res?.summary) setAiScopeSummary(res.summary);
      toast(res?.message || 'Pengaturan Target Pelanggan AI tersimpan.', 'success');
      if (targetScope === 'ALL' && newScope === 'ALL') {
        toast('Semua customer kini eligible AI. Conversation legacy yang tersenyap tetap di HUMAN_HANDLING: release manual via panel per-customer.', 'info');
      }
    } catch (err: any) {
      toast(`Gagal menyimpan Target Pelanggan AI: ${err.message}`, 'error');
    } finally {
      setSavingAiScope(false);
    }
  };

  const loadCapiConfig = async () => {
    try {
      const res = await apiRequest('/api/admin/capi-config');
      const d = res?.data;
      if (d) {
        setMetaPixelId(d.metaPixelId || '');
        setCapiConfigured(!!d.hasCapiAccessToken);
        setCapiSource(d.capiTokenSource || 'none');
        setCapiAccessToken(d.hasCapiAccessToken ? CAPI_TOKEN_MASK : '');
      }
    } catch (err) {
      console.warn('Failed to load Meta Pixel & CAPI config:', err);
    }
  };

  const handleSaveCapiConfig = async () => {
    setSavingCapi(true);
    try {
      const body: any = {};
      if (metaPixelId !== '') body.metaPixelId = metaPixelId;
      if (capiAccessToken !== '' && capiAccessToken !== CAPI_TOKEN_MASK) body.capiAccessToken = capiAccessToken;
      const res = await apiRequest('/api/admin/capi-config', { method: 'PATCH', body: JSON.stringify(body) });
      setCapiConfigured(!!res?.data?.hasCapiAccessToken);
      setMetaPixelId(res?.data?.metaPixelId || metaPixelId);
      setCapiAccessToken(CAPI_TOKEN_MASK);
      setCapiSource('db');
      toast(res?.message || 'Konfigurasi Meta Pixel & CAPI tersimpan.', 'success');
      resetInlineDraftBaseline();
    } catch (err: any) {
      toast(`Gagal menyimpan config Meta Pixel & CAPI: ${err.message}`, 'error');
    } finally {
      setSavingCapi(false);
    }
  };

  const loadWhatsAppProvider = async () => {
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider');
      const d = res?.data;
      if (d) {
        setProvider(d.provider || 'WAHA');
        setWahaStatus(d.wahaStatus || 'UNKNOWN');
        setWahaSessionId(d.wahaSessionId || 'default');
        setWahaOutboundCutoff(Boolean(d.wahaOutboundCutoff));
        setSyncPinToWhatsApp(Boolean(d.syncPinToWhatsApp));
        setSyncFavoritesToWhatsApp(Boolean(d.syncFavoritesToWhatsApp));
        setWabaConfigured(!!d.waba?.configured);
        setWabaPhoneNumberId(d.waba?.phoneNumberId || '');
        setWabaBusinessAccountId(d.waba?.businessAccountId || '');
        setWabaWebhookVerifyToken(d.waba?.hasWebhookVerifyToken ? d.waba.webhookVerifyToken : '');
        if (Array.isArray(d.templates)) setWabaTemplates(d.templates);
      }
    } catch (err) {
      console.warn('Failed to load WhatsApp provider config:', err);
    }
  };

  const handleToggleSyncPin = async (newVal: boolean) => {
    const isConfirm = await confirm({
      title: newVal ? 'Sinkronkan Pin ke WhatsApp?' : 'Matikan Sinkronisasi Pin?',
      message: newVal
        ? 'Pin percakapan di dashboard akan ikut disematkan di aplikasi WhatsApp (App State), dan perubahan pin dari HP akan muncul/diselaraskan di dashboard saat percakapan dibuka atau saat aksi pin/unpin dicek. Mutasi App State pernah memicu logout perangkat (device_removed) — aktifkan hanya untuk nomor yang siap di-scan ulang QR bila terjadi masalah.'
        : 'Pin percakapan kembali hanya berlaku di dashboard dan perubahan pin dari HP tidak diselaraskan. Pin yang sudah terpasang di WhatsApp tidak diubah.',
      confirmText: newVal ? 'Ya, Aktifkan' : 'Ya, Matikan',
      danger: newVal,
    });
    if (!isConfirm) return;

    setTogglingSyncPin(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider', {
        method: 'PATCH',
        body: JSON.stringify({ sync_pin_to_whatsapp: newVal }),
      });
      if (res && res.success) {
        setSyncPinToWhatsApp(Boolean(res.data?.syncPinToWhatsApp ?? newVal));
        toast(newVal ? 'Sinkronisasi pin ke WhatsApp aktif.' : 'Sinkronisasi pin dimatikan (pin internal saja).', 'success');
      }
    } catch (err: any) {
      toast(`Gagal mengubah sinkronisasi pin: ${err.message}`, 'error');
    } finally {
      setTogglingSyncPin(false);
    }
  };

  const handleToggleSyncFavorites = async (newVal: boolean) => {
    const isConfirm = await confirm({
      title: newVal ? 'Sinkronkan Favorit ke WhatsApp?' : 'Matikan Sinkronisasi Favorit?',
      message: newVal
        ? 'Favorit di dashboard akan disinkronkan ke WhatsApp (daftar favorit penuh/App State). Saat Anda menambah/menghapus favorit dari dashboard, sistem menimpa daftar favorit WhatsApp sesuai data terbaru. Perubahan favorit dari HP tetap masuk ke sistem. Mutasi App State bisa memicu logout perangkat (device_removed) pada beberapa akun - aktifkan hanya bila siap memantau dan scan ulang QR jika terjadi masalah.'
        : 'Favorit kembali hanya berlaku di dashboard. Perubahan favorit dari HP tetap bisa masuk ke sistem, tetapi dashboard tidak akan mengubah daftar favorit di WhatsApp.',
      confirmText: newVal ? 'Ya, Aktifkan' : 'Ya, Matikan',
      danger: newVal,
    });
    if (!isConfirm) return;

    setTogglingSyncFavorites(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider', {
        method: 'PATCH',
        body: JSON.stringify({ sync_favorites_to_whatsapp: newVal }),
      });
      if (res && res.success) {
        setSyncFavoritesToWhatsApp(Boolean(res.data?.syncFavoritesToWhatsApp ?? newVal));
        toast(newVal ? 'Sinkronisasi favorit ke WhatsApp aktif.' : 'Sinkronisasi favorit dimatikan (favorit lokal saja).', 'success');
      }
    } catch (err: any) {
      toast(`Gagal mengubah sinkronisasi favorit: ${err.message}`, 'error');
    } finally {
      setTogglingSyncFavorites(false);
    }
  };

  const handleToggleOutboundCutoff = async (newVal: boolean) => {
    const isConfirm = await confirm({
      title: newVal ? 'Putuskan Aliran Internal?' : 'Sambungkan Aliran Internal?',
      message: newVal
        ? 'Putuskan aliran pengiriman pesan keluar bot ke WAHA? Sesi WhatsApp di HP tetap aktif dan login, namun bot tidak akan mengirim pesan keluar apa pun sampai disambungkan kembali.'
        : 'Sambungkan kembali aliran pengiriman pesan keluar bot ke WAHA?',
      confirmText: newVal ? 'Ya, Putuskan Cut-Off' : 'Ya, Sambungkan',
      danger: newVal,
    });
    if (!isConfirm) return;

    setTogglingCutoff(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider/cutoff', {
        method: 'PATCH',
        body: JSON.stringify({ cutOff: newVal }),
      });
      if (res && res.success) {
        setWahaOutboundCutoff(Boolean(res.wahaOutboundCutoff));
        toast(res.message || 'Status cut-off internal berhasil diperbarui.', 'success');
      }
    } catch (err: any) {
      toast(`Gagal mengubah status cut-off: ${err.message}`, 'error');
    } finally {
      setTogglingCutoff(false);
    }
  };

  // Fitur 1: muat QR + status session WAHA per-tenant dari GET /api/admin/whatsapp-provider/qr
  const loadQr = async () => {
    setLoadingQr(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider/qr');
      const d = res?.data;
      if (d) {
        setQrStatus(d.status || 'UNKNOWN');
        setQrMessage(d.message || '');
        setQrData(d.qr || null);
        if (d.sessionId) setWahaSessionId(d.sessionId);
        if (d.status) setWahaStatus(d.status);
      } else {
        setQrData(null);
        setQrStatus('UNKNOWN');
      }
    } catch (err: any) {
      setQrData(null);
      setQrStatus('UNKNOWN');
      setQrMessage(`Gagal mengambil QR: ${err.message}`);
    } finally {
      setLoadingQr(false);
    }
  };

  // Fitur 1: tombol "Mulai Session" saat status STOPPED/STOPPING/FAILED (POST .../session/start)
  const handleStartSession = async () => {
    setStartingSession(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider/session/start', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const d = res?.data;
      if (d) {
        setQrStatus(d.status || 'UNKNOWN');
        setQrMessage(d.message || '');
        setQrData(d.qr || null);
        if (d.sessionId) setWahaSessionId(d.sessionId);
        if (d.status) setWahaStatus(d.status);
      }
      toast(d?.message || 'Session WAHA dimulai.', 'success');
    } catch (err: any) {
      toast(`Gagal memulai session WAHA: ${err.message}`, 'error');
    } finally {
      setStartingSession(false);
    }
  };

  // Tombol start berguna saat session mati/terputus; WORKING/SCAN_QR_CODE tidak perlu.
  const canStartSession = ['STOPPED', 'STOPPING', 'FAILED', 'DISCONNECTED', 'UNKNOWN'].includes(qrStatus);
  // Session FAILED yang sudah-paired tidak bisa di-recover hanya dengan start
  // (Noise Handshake failure baileys) — butuh reset penuh (delete → create → start).
  const canResetSession = qrStatus === 'FAILED';

  // Fitur 1: tombol "Reset Session" saat status FAILED — delete → create ulang (webhook dipertahankan) → start → QR baru.
  const handleResetSession = async () => {
    const ok = await confirm({
      title: 'Reset Session WhatsApp?',
      message:
        'Session FAILED akan dihapus dan dibuat ulang, lalu muncul QR baru untuk dipindai ulang. ' +
        'Perangkat WhatsApp lama akan terlepas dari session ini. Lanjutkan?',
      confirmText: 'Reset & Scan Ulang',
      cancelText: 'Batal',
      danger: true,
    });
    if (!ok) return;

    setResettingSession(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider/session/reset', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const d = res?.data;
      if (d) {
        setQrStatus(d.status || 'UNKNOWN');
        setQrMessage(d.message || '');
        setQrData(d.qr || null);
        if (d.sessionId) setWahaSessionId(d.sessionId);
        if (d.status) setWahaStatus(d.status);
      }
      toast(d?.message || 'Session WAHA berhasil di-reset. Pindai QR baru untuk menghubungkan ulang.', 'success');
    } catch (err: any) {
      toast(`Gagal mereset session WAHA: ${err.message}`, 'error');
    } finally {
      setResettingSession(false);
    }
  };

  const [disconnectingSession, setDisconnectingSession] = useState(false);

  const handleDisconnectSession = async () => {
    const ok = await confirm({
      title: 'Putuskan Koneksi WAHA?',
      message:
        'Koneksi WhatsApp WAHA akan terputus (logout/stop session). ' +
        'Bot tidak akan bisa menerima/mengirim pesan WAHA sampai session dihubungkan kembali via Scan QR.',
      confirmText: 'Putuskan Koneksi',
      cancelText: 'Batal',
      danger: true,
    });
    if (!ok) return;

    setDisconnectingSession(true);
    try {
      const res = await apiRequest('/api/admin/whatsapp-provider/session/disconnect', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      const d = res?.data;
      if (d) {
        setQrStatus(d.status || 'STOPPED');
        setQrMessage(d.message || 'Session terputus.');
        setQrData(null);
        if (d.status) setWahaStatus(d.status);
      }
      // GERBANG JUJUR: WAHA yang masih melaporkan session aktif tidak boleh
      // diumumkan "berhasil diputuskan" — toast sukses palsu inilah yang dulu
      // membuat badge kembali hijau tanpa penjelasan.
      if (d?.disconnected === false) {
        toast(d.message || 'Koneksi WAHA masih tersambung. Coba lagi.', 'error');
        await loadQr();
        return;
      }
      if (d?.verified === false) {
        toast(d.message || 'Perintah putus dikirim, status akhir belum terverifikasi.', 'info');
      } else {
        toast('Koneksi WAHA berhasil diputuskan (Disconnected).', 'success');
      }
      await loadQr();
    } catch (err: any) {
      toast(`Gagal memutuskan koneksi WAHA: ${err.message}`, 'error');
      // Respons gagal tetap bisa mengubah state server — muat ulang kebenarannya.
      await loadQr();
    } finally {
      setDisconnectingSession(false);
    }
  };

  // Auto-refresh QR hanya saat tab WAHA aktif dan status masih SCAN_QR_CODE
  // (QR ~20 detik kedaluwarsa — polling jangan membebani saat session WORKING).
  useEffect(() => {
    qrStatusRef.current = qrStatus;
  }, [qrStatus]);

  useEffect(() => {
    if (providerTab !== 'WAHA') return;
    const interval = setInterval(() => {
      if (qrStatusRef.current === 'SCAN_QR_CODE') loadQr();
    }, 15000);
    return () => clearInterval(interval);
  }, [providerTab]);

  const handleToggleProvider = async (val: 'WAHA' | 'WABA') => {
    setSavingProvider(true);
    try {
      const body: any = { provider: val };
      if (val === 'WABA' && wabaPhoneNumberId) body.waba_phone_number_id = wabaPhoneNumberId;
      if (val === 'WABA' && wabaBusinessAccountId) body.waba_business_account_id = wabaBusinessAccountId;
      if (val === 'WABA' && wabaAccessToken) body.waba_access_token = wabaAccessToken;
      if (val === 'WABA' && wabaWebhookVerifyToken) body.waba_webhook_verify_token = wabaWebhookVerifyToken;

      await apiRequest('/api/admin/whatsapp-provider', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setProvider(val);
      toast(`WhatsApp provider switched to ${val}`, 'success');
      await loadWhatsAppProvider();
    } catch (err: any) {
      toast(`Failed to switch provider: ${err.message}`, 'error');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleSaveWabaConfig = async () => {
    setSavingProvider(true);
    try {
      const body: any = {
        waba_phone_number_id: wabaPhoneNumberId,
        waba_business_account_id: wabaBusinessAccountId,
        waba_webhook_verify_token: wabaWebhookVerifyToken,
      };
      if (wabaAccessToken) body.waba_access_token = wabaAccessToken;

      await apiRequest('/api/admin/whatsapp-provider', {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setWabaAccessToken('');
      toast('WABA credentials saved securely (AES-256 encrypted)', 'success');
      await loadWhatsAppProvider();
      resetInlineDraftBaseline();
    } catch (err: any) {
      toast(`Failed to save WABA config: ${err.message}`, 'error');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleSaveWabaTemplate = async (type: string, variant: number, templateName: string) => {
    try {
      await apiRequest('/api/admin/waba-templates', {
        method: 'POST',
        body: JSON.stringify({ type, variant, templateName }),
      });
      toast(`WABA template mapping ${type} saved`, 'success');
      await loadWhatsAppProvider();
    } catch (err: any) {
      toast(`Failed to save template mapping: ${err.message}`, 'error');
    }
  };

  const handleSaveGlobalToggle = async (val: boolean) => {
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ globalBotActive: val })
      });
      setGlobalBotActive(val);
      toast(`Chatbot status changed to: ${val ? 'ACTIVE (ON)' : 'DISABLED (OFF)'}`, 'success');
    } catch (err: any) {
      toast(`Failed to change bot status: ${err.message}`, 'error');
    }
  };

  const handleSaveBranch = () => {
    localStorage.setItem('kala_branch_settings', JSON.stringify({
      lat,
      lng,
      name: branchName
    }));
    toast('Branch coordinates updated successfully!', 'success');
  };

  const handleSaveOngkirTiers = async () => {
    try {
      await apiRequest('/api/admin/delivery-tiers', {
        method: 'POST',
        body: JSON.stringify({ tiers: ongkirTiers })
      });
      toast('Delivery fee tierings updated successfully on server!', 'success');
    } catch (err: any) {
      toast(`Failed to save delivery fee tierings: ${err.message}`, 'error');
    }
  };

  if (subTab === 'cs') {
    return <Navigate to="/admin/customer-service" replace />;
  }
  if (subTab === 'telegram') {
    return (
      <div className="space-y-4">
        <button onClick={() => setSearchParams({}, { replace: true })} className="text-xs text-accent hover:underline flex items-center gap-1">
          ← Kembali ke Settings
        </button>
        <TelegramIntegration />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {settingsLoadError && (
        <div className="bg-surface border border-divider rounded-2xl shadow-xs">
          <ErrorState
            title="Sebagian pengaturan gagal dimuat"
            description={settingsLoadError}
            // Retry memuat ulang halaman karena loader awal berjalan di dalam
            // useEffect; menariknya keluar akan mengubah urutan inisialisasi
            // seluruh 13 panel.
            onRetry={() => window.location.reload()}
            retryLabel="Muat ulang"
          />
        </div>
      )}
      {/* Header & Category Navigation Tabs */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-divider pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink flex items-center space-x-2">
            <SettingsIcon className="text-accent" size={22} />
            <span>Operational Settings</span>
          </h1>
          <p className="text-xs text-ink-3 mt-0.5">Konfigurasi WhatsApp provider, AI router, Meta Pixel/CAPI, dan operasional bot</p>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex flex-wrap gap-1.5 p-1 bg-fill-1 dark:bg-surface border border-divider rounded-2xl w-full md:w-auto">
          <button
            onClick={() => requestCategoryChange('ALL')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
              activeCategory === 'ALL'
                ? 'bg-accent text-accent-ink shadow-xs'
                : 'text-ink-2 hover:text-ink dark:hover:text-ink hover:bg-white/60 dark:hover:bg-fill-1/60'
            }`}
          >
            <Layers size={13} />
            <span>Semua</span>
          </button>
          <button
            onClick={() => requestCategoryChange('CHANNEL_AI')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
              activeCategory === 'CHANNEL_AI'
                ? 'bg-accent text-accent-ink shadow-xs'
                : 'text-ink-2 hover:text-ink dark:hover:text-ink hover:bg-white/60 dark:hover:bg-fill-1/60'
            }`}
          >
            <MessageCircle size={13} />
            <span>Channel &amp; AI</span>
          </button>
          <button
            onClick={() => requestCategoryChange('META_MARKETING')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
              activeCategory === 'META_MARKETING'
                ? 'bg-accent text-accent-ink shadow-xs'
                : 'text-ink-2 hover:text-ink dark:hover:text-ink hover:bg-white/60 dark:hover:bg-fill-1/60'
            }`}
          >
            <BarChart3 size={13} />
            <span>Meta &amp; Marketing</span>
          </button>
          <button
            onClick={() => requestCategoryChange('INTEGRATION_REPORTS')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
              activeCategory === 'INTEGRATION_REPORTS'
                ? 'bg-accent text-accent-ink shadow-xs'
                : 'text-ink-2 hover:text-ink dark:hover:text-ink hover:bg-white/60 dark:hover:bg-fill-1/60'
            }`}
          >
            <Cloud size={13} />
            <span>Integrasi &amp; Laporan</span>
          </button>
          <button
            onClick={() => requestCategoryChange('APP_OPS')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
              activeCategory === 'APP_OPS'
                ? 'bg-accent text-accent-ink shadow-xs'
                : 'text-ink-2 hover:text-ink dark:hover:text-ink hover:bg-white/60 dark:hover:bg-fill-1/60'
            }`}
          >
            <Smartphone size={13} />
            <span>Operasional &amp; App</span>
          </button>
        </div>
      </div>

      {/* CATEGORY 1: CHANNEL & AI ENGINE */}
      {(activeCategory === 'ALL' || activeCategory === 'CHANNEL_AI') && (
        <div className="space-y-6">
          {/* WhatsApp Gateway — channel utama + sub-tab WAHA/WABA */}
          <WhatsAppProviderPanel
            provider={provider}
            providerTab={providerTab}
            setProviderTab={setProviderTab}
            savingProvider={savingProvider}
            handleToggleProvider={handleToggleProvider}
            loadWhatsAppProvider={loadWhatsAppProvider}
            wahaStatus={wahaStatus}
            wahaSessionId={wahaSessionId}
            wahaOutboundCutoff={wahaOutboundCutoff}
            togglingCutoff={togglingCutoff}
            handleToggleOutboundCutoff={handleToggleOutboundCutoff}
            syncPinToWhatsApp={syncPinToWhatsApp}
            togglingSyncPin={togglingSyncPin}
            handleToggleSyncPin={handleToggleSyncPin}
            syncFavoritesToWhatsApp={syncFavoritesToWhatsApp}
            togglingSyncFavorites={togglingSyncFavorites}
            handleToggleSyncFavorites={handleToggleSyncFavorites}
            qrData={qrData}
            qrStatus={qrStatus}
            qrMessage={qrMessage}
            loadingQr={loadingQr}
            startingSession={startingSession}
            resettingSession={resettingSession}
            disconnectingSession={disconnectingSession}
            canStartSession={canStartSession}
            canResetSession={canResetSession}
            loadQr={loadQr}
            handleDisconnectSession={handleDisconnectSession}
            handleStartSession={handleStartSession}
            handleResetSession={handleResetSession}
            wabaConfigured={wabaConfigured}
            wabaPhoneNumberId={wabaPhoneNumberId}
            setWabaPhoneNumberId={setWabaPhoneNumberId}
            wabaBusinessAccountId={wabaBusinessAccountId}
            setWabaBusinessAccountId={setWabaBusinessAccountId}
            wabaAccessToken={wabaAccessToken}
            setWabaAccessToken={setWabaAccessToken}
            wabaWebhookVerifyToken={wabaWebhookVerifyToken}
            setWabaWebhookVerifyToken={setWabaWebhookVerifyToken}
            handleSaveWabaConfig={handleSaveWabaConfig}
            wabaTemplates={wabaTemplates}
            handleSaveWabaTemplate={handleSaveWabaTemplate}
          />

          {/* Konfigurasi Model AI Per-Tugas (Slot Extractor, Balasan Chat, QC) */}
          <AiModelSettingsPanel />

          {/* AI Rollout Scope (target pelanggan AI) */}
          <AiRouterPanel
            aiScope={aiScope}
            aiScopeCutoffAt={aiScopeCutoffAt}
            legacyBypassBot={legacyBypassBot}
            repeatPatientBypassBot={repeatPatientBypassBot}
            aiScopeSummary={aiScopeSummary}
            savingAiScope={savingAiScope}
            handleUpdateAiScope={handleUpdateAiScope}
          />

          {/* Global Bot ON/OFF Toggle */}
          <div className="bg-surface border border-divider rounded-2xl p-5 space-y-3 shadow-xs">
            <h3 className="text-sm font-bold text-ink flex items-center space-x-2">
              <ShieldCheck className="text-accent" size={16} />
              <span>Global Chatbot Toggle</span>
            </h3>
            <p className="text-xs text-ink-3 leading-relaxed">
              Aktifkan atau nonaktifkan bot AI secara global. Saat dinonaktifkan, semua pesan WhatsApp masuk akan otomatis dialihkan ke antrian manusia (Staff / Bidan).
            </p>
            <div className="flex items-center justify-between p-3.5 rounded-xl bg-surface-2 border border-divider mt-2">
              <div>
                <span className="text-xs font-bold text-ink block">AI Auto-Responder Bot</span>
                <span className="text-[11px] text-ink-3">Respon otomatis pesan baru oleh bot</span>
              </div>
              <ToggleSwitch
                checked={globalBotActive}
                onChange={(next) => handleSaveGlobalToggle(next)}
                onLabel="BOT ON (AKTIF)"
                offLabel="BOT OFF (NONAKTIF)"
                size="md"
              />
            </div>
          </div>
        </div>
      )}

      {/* CATEGORY 2: META ADS & MARKETING */}
      {(activeCategory === 'ALL' || activeCategory === 'META_MARKETING') && (
        <div className="space-y-6">
          {/* Meta Pixel & CAPI Settings */}
          <MetaCapiPanel
            metaPixelId={metaPixelId}
            setMetaPixelId={setMetaPixelId}
            capiAccessToken={capiAccessToken}
            setCapiAccessToken={setCapiAccessToken}
            capiConfigured={capiConfigured}
            capiSource={capiSource}
            savingCapi={savingCapi}
            handleSaveCapi={handleSaveCapiConfig}
            autoSendPurchaseCapi={autoSendPurchaseCapi}
            savingPurchaseModeration={savingPurchaseModeration}
            handleTogglePurchaseModeration={handleSavePurchaseModeration}
            metaPurchasePolicy={metaPurchasePolicy}
            savingPurchasePolicy={savingPurchasePolicy}
            handleSavePurchasePolicy={handleSavePurchasePolicy}
          />

          {/* Pricelist & MQL Automation Settings */}
          <MqlSettingsPanel
            initialPricelistUrl={pricelistImageUrl}
            onPricelistSaved={loadPricelistImage}
            mqlThresholdBubbles={mqlThresholdBubbles}
            setMqlThresholdBubbles={setMqlThresholdBubbles}
            mqlAutoLeadEnabled={mqlAutoLeadEnabled}
            setMqlAutoLeadEnabled={setMqlAutoLeadEnabled}
            savingMql={savingMql}
            handleSaveMql={handleSaveMqlSettings}
          />

          {/* Logo Brand Publik & Promo Diskon Melayang */}
          <PricelistPromoPanel />

            {/* Broadcast & Quiet Hours with Alert Banner */}
            <div className="bg-surface border border-divider rounded-2xl p-5 space-y-4 shadow-xs">
              {/* Out of scope Alert banner */}
              <div className="p-3.5 rounded-xl bg-warning-soft border border-warning-line text-warning flex items-start space-x-2 text-xs">
                <AlertTriangle className="flex-shrink-0 mt-0.5 text-warning" size={15} />
                <div>
                  <p className="font-bold">Broadcast &amp; Quiet Hours Engine</p>
                  <p className="mt-0.5 text-[11px] text-warning">
                    Fitur broadcast campaign terjadwal saat ini bersifat antrian manual.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-bold text-ink flex items-center space-x-2">
                  <Volume2 className="text-accent" size={16} />
                  <span>Broadcast Message Editor</span>
                </h3>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-ink">Broadcast Teks</label>
                  <textarea
                    rows={3}
                    value={broadcastText}
                    onChange={(e) => setBroadcastText(e.target.value)}
                    placeholder="Kirim promo bulanan ke pelanggan loyal..."
                    className="w-full p-2.5 bg-surface border border-divider rounded-xl text-xs text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent resize-none shadow-xs"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-ink">Random Delay (detik)</label>
                    <input
                      type="number"
                      value={randomDelay}
                      onChange={(e) => setRandomDelay(parseInt(e.target.value) || 0)}
                      className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-ink">Quiet Hours (Mulai - Selesai)</label>
                    <div className="flex space-x-1.5 items-center">
                      <input
                        type="time"
                        value={quietHoursStart}
                        onChange={(e) => setQuietHoursStart(e.target.value)}
                        className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink text-center focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                      />
                      <span className="text-ink-3">-</span>
                      <input
                        type="time"
                        value={quietHoursEnd}
                        onChange={(e) => setQuietHoursEnd(e.target.value)}
                        className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink text-center focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                      />
                    </div>
                  </div>
                </div>

                <button
                  disabled
                  className="w-full py-2 bg-fill-1 border border-divider text-ink-3 rounded-xl text-xs font-semibold cursor-not-allowed flex items-center justify-center space-x-1"
                  title="Menunggu broadcast scheduler"
                >
                  <span>Antrikan Broadcast Campaign</span>
                </button>
              </div>
            </div>

                    {/* Gateway: CTA & Greetings WA (konsolidasi dari rute /admin/customer-service) */}
          <div className="bg-surface border border-divider rounded-2xl p-5 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-xl bg-accent-soft text-accent border border-divider">
                  <MessageCircle size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-ink">Template Greetings &amp; Format Tracking CTA</h3>
                  <p className="text-xs text-ink-3 mt-0.5 leading-relaxed">
                    Kelola teks sapaan WhatsApp pembuka, format pelacakan Promo [%ID%], dan pembuat link CTA iklan otomatis.
                  </p>
                </div>
              </div>
              <Link
                to="/admin/customer-service"
                className="min-h-[36px] px-4 py-2 rounded-xl bg-accent hover:bg-accent active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-accent/40 transition text-xs font-bold text-on-solid shadow-xs flex items-center gap-1.5 shrink-0"
              >
                <span>Buka Pengaturan Greetings &amp; CTA</span>
                <ArrowRight size={14} />
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* CATEGORY 3: INTEGRATION & REPORTS */}
      {(activeCategory === 'ALL' || activeCategory === 'INTEGRATION_REPORTS') && (
        <div className="space-y-6">
          {/* Daily Ops Report Settings Panel */}
          <DailyReportPanel />

          {/* Unified Google Integration Panel (Contacts & Drive Backup) */}
          <GoogleIntegrationPanel />
        </div>
      )}

      {/* CATEGORY 4: APP & OPERATIONS */}
      {(activeCategory === 'ALL' || activeCategory === 'APP_OPS') && (
        <div className="space-y-6">
          {/* Panel Pembayaran & QRIS Klinik */}
          <PaymentInfoPanel />

          {/* Panel Delay Watchdog & Peringatan Keberangkatan */}
          <DelayWatchdogSettingsPanel />

          {/* [AG] Panel Loyalty Program & Tracking Link */}
          <LoyaltySettingsPanel />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Left column: Install App, Appearance, & Media Retention */}
          <div className="space-y-6">
            {/* Tampilan & Tema (Light / Dark / System) */}
            <AppearancePanel />

            {/* Install App (PWA) */}
            <InstallAppPanel />

            {/* Media Retention Panel */}
            <MediaRetentionPanel
              mediaRetentionDays={mediaRetentionDays}
              setMediaRetentionDays={setMediaRetentionDays}
              mediaEnvFallbackDays={mediaEnvFallbackDays}
              savingMediaRetention={savingMediaRetention}
              handleSaveMediaRetention={handleSaveMediaRetention}
            />

            {/* Coordinate picker & Branch Map */}
            <div className="bg-surface border border-divider rounded-2xl p-5 space-y-3 shadow-xs">
              <h3 className="text-sm font-bold text-ink flex items-center space-x-2">
                <MapPin className="text-accent" size={16} />
                <span>Branch Coordinate Picker (Map)</span>
              </h3>

              {/* Out of scope Alert banner */}
              <div className="p-3 rounded-xl bg-warning-soft border border-warning-line text-warning flex items-start space-x-2 text-xs">
                <AlertTriangle className="flex-shrink-0 mt-0.5 text-warning" size={14} />
                <div>
                  <p className="font-bold">UI Demo Only (Belum Tersambung Backend Tier 2.4)</p>
                  <p className="mt-0.5 text-[11px] text-warning">
                    Data koordinat cabang yang diinput di sini hanya tersimpan lokal di browser.
                  </p>
                </div>
              </div>

              <p className="text-xs text-ink-3">
                Atur titik lokasi GPS cabang klinik untuk perhitungan estimasi jarak ongkir homecare.
              </p>

              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-ink">Nama Cabang</label>
                  <input
                    type="text"
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    className="w-full p-2.5 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-ink">Latitude</label>
                    <input
                      type="number"
                      step="0.0001"
                      value={lat}
                      onChange={(e) => setLat(parseFloat(e.target.value))}
                      className="w-full p-2.5 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-bold text-ink">Longitude</label>
                    <input
                      type="number"
                      step="0.0001"
                      value={lng}
                      onChange={(e) => setLng(parseFloat(e.target.value))}
                      className="w-full p-2.5 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                    />
                  </div>
                </div>

                {/* Simulated Map */}
                <div className="h-36 rounded-xl bg-surface-2 border border-divider relative overflow-hidden flex items-center justify-center">
                  <Map className="absolute text-strong w-full h-full opacity-30" />
                  <div className="relative text-center space-y-0.5">
                    <MapPin className="mx-auto text-accent" size={22} />
                    <p className="text-xs text-ink font-semibold">{branchName}</p>
                    <p className="text-[10px] text-ink-3">[{lat}, {lng}]</p>
                  </div>
                </div>

                <button
                  onClick={handleSaveBranch}
                  className="px-3.5 py-2 bg-accent hover:bg-accent-hover text-accent-ink rounded-xl text-xs font-semibold transition flex items-center space-x-1.5 shadow-xs"
                >
                  <Check size={13} />
                  <span>Simpan Koordinat Lokasi</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right column: Tiering Ongkir & Broadcast Engine */}
          <div className="space-y-6">
            {/* Delivery fee tiering */}
            <div className="bg-surface border border-divider rounded-2xl p-5 space-y-3 shadow-xs">
              <div className="flex justify-between items-center">
                <h3 className="text-sm font-bold text-ink flex items-center space-x-2">
                  <Truck className="text-accent" size={16} />
                  <span>Delivery Fee Tiering (Homecare)</span>
                </h3>
                <Link
                  to="/admin/delivery"
                  className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-accent-soft text-accent border border-divider text-[11px] font-bold hover:bg-accent-soft transition shadow-2xs"
                >
                  <span>Editor Lengkap</span>
                  <ArrowRight size={11} />
                </Link>
              </div>

              <p className="text-xs text-ink-3 leading-relaxed">
                Tentukan tarif biaya pengiriman normal &amp; potongan promo berdasarkan jarak rute.
              </p>

              <div className="space-y-2.5">
                {ongkirTiers.map((tier, idx) => (
                  <div key={tier.id} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
                    <div className="space-y-1">
                      <label className="text-[10px] text-ink-3 block uppercase font-bold">Max Dist (km)</label>
                      <input
                        type="number"
                        value={tier.maxDist}
                        onChange={(e) => {
                          const newTiers = [...ongkirTiers];
                          newTiers[idx].maxDist = parseFloat(e.target.value);
                          setOngkirTiers(newTiers);
                        }}
                        className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-ink-3 block uppercase font-bold">Tarif (Rp)</label>
                      <input
                        type="number"
                        value={tier.fee}
                        onChange={(e) => {
                          const newTiers = [...ongkirTiers];
                          newTiers[idx].fee = parseInt(e.target.value);
                          setOngkirTiers(newTiers);
                        }}
                        className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-ink-3 block uppercase font-bold">Promo (Rp)</label>
                      <input
                        type="number"
                        value={tier.promoDiscount !== undefined ? tier.promoDiscount : 0}
                        onChange={(e) => {
                          const newTiers = [...ongkirTiers];
                          newTiers[idx].promoDiscount = parseInt(e.target.value) || 0;
                          setOngkirTiers(newTiers);
                        }}
                        className="w-full p-2 bg-surface border border-divider rounded-xl text-xs text-ink focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent shadow-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-ink-3 block uppercase font-bold">Ongkir Jadi</label>
                      <div
                        className={`w-full p-2 rounded-xl text-xs font-bold text-center shadow-xs ${
                          (tier.fee || 0) - (tier.promoDiscount || 0) <= 0
                            ? 'bg-success-soft border border-success-line text-success'
                            : 'bg-accent-soft border border-divider text-accent'
                        }`}
                      >
                        {Math.max(0, (tier.fee || 0) - (tier.promoDiscount || 0)) === 0
                          ? 'GRATIS'
                          : (tier.fee || 0) - (tier.promoDiscount || 0) >= 1000000
                          ? `Rp ${((tier.fee || 0) - (tier.promoDiscount || 0)) / 1000000}jt`
                          : `Rp ${Math.max(0, (tier.fee || 0) - (tier.promoDiscount || 0)).toLocaleString('id-ID')}`}
                      </div>
                    </div>
                    <div className="flex space-x-2 items-end pb-1">
                      <button
                        onClick={() => { setOngkirTiers(ongkirTiers.filter(t => t.id !== tier.id)); }}
                        className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/50 text-rose-600 dark:text-danger hover:bg-rose-100 dark:hover:bg-rose-900/40 transition flex justify-center items-center shadow-xs"
                        title="Hapus Tier"
                      >
                        <Trash size={12} />
                      </button>
                    </div>
                  </div>
                ))}

                <div className="pt-2 flex justify-between items-center">
                  <button
                    onClick={() => { setOngkirTiers([...ongkirTiers, { id: Date.now(), maxDist: 20, fee: 30000, promoDiscount: 5000 }]); }}
                    className="px-3 py-1.5 bg-surface hover:bg-fill-1 border border-divider rounded-xl text-xs font-semibold text-ink flex items-center space-x-1 shadow-xs"
                  >
                    <Plus size={11} />
                    <span>Tambah Tier</span>
                  </button>

                  <button
                    onClick={handleSaveOngkirTiers}
                    className="px-3.5 py-1.5 bg-accent hover:bg-accent-hover text-accent-ink rounded-xl text-xs font-semibold transition flex items-center space-x-1 shadow-xs"
                  >
                    <Check size={12} />
                    <span>Simpan Tiers</span>
                  </button>
                </div>
              </div>
            </div>


          </div>
        </div>
        </div>
      )}
    </div>
  );
};
