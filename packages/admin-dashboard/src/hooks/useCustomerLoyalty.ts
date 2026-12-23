import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../services/api';

export interface CustomerLoyaltyStateDto {
  enabled: boolean;
  totalCompletedCount: number;
  offset: number;
  currentPosition: number;
  cycleLength: number;
  currentCycle: number;
  completedInCycle: number;
  nextTreatmentNumber: number;
  remainingPool: number[];
  milestones: Array<{ treatmentNumber: number; discountPct: number }>;
  lapsedMilestones: Array<{ treatmentNumber: number; discountPct: number }>;
  usedInCycle: Array<{ treatmentNumber: number; discountPct: number; redemptionType: string }>;
  birthdayEligible: boolean;
  birthdayChildName: string | null;
  birthdayDisplay: string;
  nextDiscount: {
    discountPct: number;
    redemptionType: 'milestone' | 'birthday';
    childId: string | null;
    childName: string | null;
    reason: string;
  } | null;
}

export interface CustomerLoyaltySummaryDto {
  customerId: string;
  phone: string;
  customerName: string | null;
  state: CustomerLoyaltyStateDto;
  notes: string | null;
  trackingPath: string;
  referenceDateBasis?: 'upcoming_booking' | 'explicit_booking_date' | 'current_month';
}

/**
 * [AG] Hook modular untuk memuat & menyesuaikan status loyalty customer.
 * bookingDate opsional (YYYY-MM-DD dari form) menjadi acuan bulan ulang tahun.
 */
export function useCustomerLoyalty(customerId?: string | null, bookingDate?: string | null) {
  const [summary, setSummary] = useState<CustomerLoyaltySummaryDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchSummary = useCallback(async () => {
    if (!customerId) {
      setSummary(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = bookingDate ? `?bookingDate=${encodeURIComponent(bookingDate)}` : '';
      const json = await apiRequest(`/api/admin/customers/${encodeURIComponent(customerId)}/loyalty${qs}`);
      if (!json?.success) {
        setError(json?.error || 'Gagal memuat status loyalty.');
        setSummary(null);
      } else {
        setSummary(json.data);
      }
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat status loyalty.');
    } finally {
      setLoading(false);
    }
  }, [customerId, bookingDate]);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary]);

  const adjustBaseline = useCallback(
    async (payload: {
      offset: number;
      notes?: string | null;
      usedOfflineSlots?: Array<{ discountPct: number; treatmentNumber: number; redemptionType: 'milestone' | 'birthday' }>;
    }) => {
      if (!customerId) return null;
      const json = await apiRequest(`/api/admin/customers/${encodeURIComponent(customerId)}/loyalty-baseline`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      if (!json?.success) {
        throw new Error(json?.error || 'Gagal menyimpan baseline loyalty.');
      }
      setSummary(json.data);
      return json.data as CustomerLoyaltySummaryDto;
    },
    [customerId]
  );

  return { summary, loading, error, refresh: fetchSummary, adjustBaseline };
}
