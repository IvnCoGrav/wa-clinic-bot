export interface User {
  id: string;
  email: string;
  name?: string;
  phone?: string;
  role: 'super_admin' | 'tenant_admin' | 'admin_cs' | 'advertiser' | 'therapist';
  tenantId: string;
  /** ADR-001: apakah fitur AI Copilot 2.0 tersedia untuk tenant user ini. */
  copilotEnabled?: boolean;
}

export interface BabyDetail {
  name: string;
  age: string;
}

export interface ChildInfo {
  id: string;
  name: string;
  birth_date: string | null;
  raw_age_text: string | null;
  age_months_at_registration: number | null;
  current_age: string;
}

export interface MomGestationalInfo {
  isPregnant: boolean;
  currentWeeks?: number;
  stageLabel: string;
}

export interface Reservation {
  id: string;
  customer_id: string;
  customer?: {
    id?: string;
    phone: string;
    name: string | null;
    is_legacy_source?: boolean;
    kelurahan: string | null;
    kecamatan: string | null;
    kota: string | null;
    lat?: number | null;
    lng?: number | null;
    ongkir: number | null;
    distance_km: number | null;
    preferences?: any;
    children?: ChildInfo[];
    totalTreatments?: number;
    ltv?: number;
  };
  treatment_category: 'BABY' | 'MOMS' | 'BOTH';
  treatment_detail: string;
  booking_date: string | null;
  duration_minutes?: number | null;
  status: 'pending' | 'confirmed' | 'en_route' | 'paused' | 'completed' | 'cancelled' | 'hold';
  raw_text: string;
  purchase_event_sent_at?: string | null;
  purchase_occurred_at?: string | null;
  payment_verified_at?: string | null;
  purchase_review_status?: 'pending' | 'approved' | 'ignored_outlier' | string;
  purchase_value?: number | null;
  discount_amount?: number | null;
  paymentEvaluation?: {
    gross: number;
    discount: number;
    net: number;
    deliveryFee: number;
    expected: number;
    receiptAmount: number | null;
    difference: number;
    tolerance: number;
    status: 'UNVERIFIED' | 'EXACT' | 'UNDERPAID' | 'OVERPAID';
    isMismatch: boolean;
    isUnderpaid: boolean;
    isOverpaid: boolean;
  } | null;
  payment_method?: 'CASH' | 'TRANSFER' | 'QRIS' | string | null;
  proof_url?: string | null;
  receipt_amount?: number | null;
  baby_details?: BabyDetail[];
  mom_gestational_info?: MomGestationalInfo;
  assigned_staff_id?: string | null;
  assigned_staff?: {
    id: string;
    name: string;
    phone?: string;
  } | null;
  series_id?: string | null;
  session_number?: number | null;
  total_sessions?: number | null;
  customer_address_id?: string | null;
  customer_address?: {
    id?: string;
    label?: string;
    address?: string;
    kelurahan?: string | null;
    kecamatan?: string | null;
    kota?: string | null;
    lat?: number | null;
    lng?: number | null;
    ongkir?: number | null;
    is_primary?: boolean | null;
  } | null;
  created_at: string;
}

export interface FAQChunk {
  id: string;
  title: string;
  question?: string;
  content: string;
  keywords?: string | null;
  source_type: 'FAQ' | 'DOCUMENT';
  created_at: string;
}

export interface UnansweredQuestion {
  id: string;
  phone: string;
  question: string;
  detectedAt: string;
}

export interface SystemStatus {
  online: boolean;
  wahaStatus: string;
  redisStatus: boolean;
  dbSize: string;
  bullQueueDepth: number;
}
