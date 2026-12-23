import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest, apiFetchRaw } from '../../services/api';
import { useUiFeedback } from '../../components/common/UiFeedback';
import { Modal } from '../../components/ui/Modal';
import {
  TrendingUp,
  DollarSign,
  Calendar,
  Users,
  ShoppingBag,
  ArrowUpRight,
  Download,
  RefreshCw,
  Search,
  CheckCircle2,
  Clock,
  ChevronDown,
  UserCheck,
  CreditCard,
  Building2,
  CalendarDays,
  FileSpreadsheet,
  Layers,
  Award,
  Wallet,
  PieChart as PieIcon,
  BarChart2,
  X,
  ExternalLink,
  Grid3X3,
  MousePointerClick,
  Target,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Bar,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
  Legend,
} from 'recharts';
import { stripBufferMetadata, cleanTreatmentName } from '../../utils/treatmentStringParser';
import { resolveStaffName } from '../../utils/resolveStaffName';
import { useTheme } from '../../contexts/ThemeContext';
import { chartTheme } from '../../lib/chartTheme';
import { RetentionTab } from '../../components/analytics/RetentionTab';
import { TreatmentHeatmapTab } from '../../components/analytics/TreatmentHeatmapTab';
import { ChartSeriesToggle, type ChartSeriesToggleItem } from '../../components/analytics/ChartSeriesToggle';
import { CumulativeTrendChart } from '../../components/analytics/CumulativeTrendChart';
import { DailyComparisonTooltip } from '../../components/analytics/DailyComparisonTooltip';
import { MetricBasisBadge } from '../../components/analytics/MetricBasisBadge';
import { MetricTypeSwitch } from '../../components/analytics/MetricTypeSwitch';
import { WeekdayProfileCard } from '../../components/analytics/WeekdayProfileCard';
import { DayOfMonthProfileCard } from '../../components/analytics/DayOfMonthProfileCard';
import { MultiMonthGrowthCard } from '../../components/analytics/MultiMonthGrowthCard';
import { resolveDailyComparisonKeys } from '../../lib/dailyChartSeries';
import { mapAnalyticsProfiles, type DailyMetricType } from '../../lib/analyticsProfiles';
import { useChartSeriesToggles } from '../../hooks/useChartSeriesToggles';
import {
  mapDailyTrendToChart,
  mapCumulativeTrendToChart,
  describeBaselineMode,
  describeCumulativeTitle,
  describeForecastMethod,
  capitalizeMonthName,
  type CumulativeChartPoint,
  type ForecastSummaryDto,
  type AnalyticsMonthPosition,
} from '../../lib/dashboard-metrics';
import { formatRupiah, formatRupiahRingkas } from '../../utils/money';
import { formatMonthYearWib, formatWib, formatWibDate } from '../../utils/dateWib';

interface MonthlyKpiSummary {
  totalRevenue: number;
  realizedRevenue: number;
  scheduledRevenue: number;
  grossRevenue?: number;
  totalDiscount?: number;
  serviceRevenue: number;
  realizedServiceRevenue: number;
  realizedLunasRevenue: number;
  realizedPendingRevenue: number;
  lunasRevenue: number;
  pendingRevenue: number;
  totalBookings: number;
  activeBookings?: number;
  nonCancelledBookings: number;
  realizedBookings: number;
  scheduledBookings: number;
  overdueBookings: number;
  completedBookings: number;
  upcomingBookings: number;
  cancelledBookings: number;
  cancellationRate?: number;
  aov: number;
  repeatCustomersCount: number;
  newCustomersCount: number;
  repeatRatePercentage: number;
  totalDeliveryFee: number;
}

interface DailyRevenuePoint {
  day: number;
  dateStr: string;
  dayName: string;
  revenue: number;
  lunasRevenue: number;
  pendingRevenue: number;
  bookingsCount: number;
  repeatRevenue?: number;
  newRevenue?: number;
  repeatBookings?: number;
  newBookings?: number;
  scheduledRevenue?: number;
  isPastOrToday: boolean;
  lastMonthRevenue?: number | null;
  lastMonthBookings?: number | null;
  avg6mRevenue?: number | null;
  avg6mBookings?: number | null;
  baselineSamples?: number;
}

interface BaselineMeta {
  available: boolean;
  reason?: 'INSUFFICIENT_HISTORY' | 'NO_HISTORY' | 'QUERY_FAILED' | 'DISABLED';
  mode: 'weekday' | 'calendar';
  smoothingWindowDays: number;
  monthsRequested: number;
  monthsUsed: number;
  windowStart: { year: number; month: number };
  windowEnd: { year: number; month: number };
  previousMonthAvailable?: boolean;
}

interface CategoryRevenueItem {
  category: string;
  label: string;
  revenue: number;
  count: number;
  percentage: number;
}

interface PaymentMethodItem {
  method: string;
  label: string;
  revenue: number;
  count: number;
  percentage: number;
  kind?: 'INSTRUMENT' | 'STATUS';
}

interface StaffPerformanceItem {
  staffId: string;
  staffName: string;
  role: string;
  totalBookings: number;
  completedBookings: number;
  revenueGenerated: number;
}

interface TopServiceItem {
  serviceName: string;
  count: number;
  estimatedRevenue: number;
  basis?: 'ITEM' | 'BOOKING';
}

interface TransactionLedgerItem {
  id: string;
  bookingDate: string | null;
  customerName: string;
  customerPhoneMasked: string;
  category: string;
  treatmentDetail: string;
  assignedStaffName: string;
  location: string;
  treatmentFee: number;
  discountAmount: number;
  netFee: number;
  deliveryFee: number;
  totalFee: number;
  paymentMethod: string;
  paymentStatus: 'LUNAS' | 'SELESAI_BELUM_VERIFIKASI' | 'TAGIH_DI_TEMPAT';
  status: string;
  isRepeatOrder: boolean;
}

interface MonthlyAnalyticsData {
  year: number;
  month: number;
  monthName: string;
  monthPosition?: AnalyticsMonthPosition;
  asOfDay?: number;
  daysInMonth?: number;
  isForecastAvailable?: boolean;
  kpi: MonthlyKpiSummary;
  revenueBasis?: {
    basis: string;
    statusFilter: string;
    includeDeliveryFee: boolean;
    includePending: boolean;
    includeUpcoming: boolean;
    discountApplied: boolean;
    label: string;
  };
  target?: {
    monthlyRevenueTarget: number | null;
    monthlyBookingTarget: number | null;
  };
  dailyTrend: DailyRevenuePoint[];
  cumulativeTrend?: CumulativeChartPoint[];
  forecastSummary?: ForecastSummaryDto;
  categoryBreakdown: CategoryRevenueItem[];
  paymentBreakdown: PaymentMethodItem[];
  staffPerformance: StaffPerformanceItem[];
  topServices: TopServiceItem[];
  transactions: TransactionLedgerItem[];
  baseline?: BaselineMeta;
  baselineProfiles?: unknown;
}

const CATEGORY_COLORS = chartTheme.series;
const PAYMENT_COLORS = [chartTheme.series[0], chartTheme.series[1], chartTheme.series[3], chartTheme.danger];

function formatCompactRupiah(amount: number): string {
  return formatRupiahRingkas(amount);
}

function getLedgerPaymentLabel(status: TransactionLedgerItem['paymentStatus']): string {
  if (status === 'LUNAS') return 'Lunas';
  if (status === 'SELESAI_BELUM_VERIFIKASI') return 'Selesai: verifikasi bayar';
  return 'Tagih di Tempat';
}

function getLedgerPaymentClass(status: TransactionLedgerItem['paymentStatus']): string {
  if (status === 'LUNAS') {
    return 'bg-bubble-out text-accent border border-accent/30';
  }
  if (status === 'SELESAI_BELUM_VERIFIKASI') {
    return 'bg-sky-100 dark:bg-fill-1/20 text-sky-800 dark:text-info border border-sky-300 dark:border-sky-800/40';
  }
  return 'bg-amber-100 dark:bg-amber-950/30 text-amber-800 dark:text-warning border border-amber-300';
}

export const FinancialAnalytics: React.FC = () => {
  const { toast } = useUiFeedback();
  const { resolved } = useTheme();
  const gridStroke = chartTheme.grid.stroke;

  const now = new Date();
  const [selectedYear, setSelectedYear] = useState<number>(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(now.getMonth() + 1);

  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState<MonthlyAnalyticsData | null>(null);

  // Table filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'LUNAS' | 'SELESAI_BELUM_VERIFIKASI' | 'TAGIH_DI_TEMPAT'>('ALL');
  const [selectedTx, setSelectedTx] = useState<TransactionLedgerItem | null>(null);
  const [activeTab, setActiveTab] = useState<'keuangan' | 'retensi' | 'heatmap'>('keuangan');

  // Chart view mode (cumulative vs daily) with localStorage persistence (Default: cumulative - Q1)
  const [chartMode, setChartMode] = useState<'cumulative' | 'daily'>(() => {
    try {
      return localStorage.getItem('fin-analytics:chart-mode') === 'daily' ? 'daily' : 'cumulative';
    } catch {
      return 'cumulative';
    }
  });

  const [baselineMonths, setBaselineMonths] = useState<3 | 6 | 12 | 'auto'>('auto');
  const [metricType, setMetricType] = useState<DailyMetricType>('revenue');
  const dailyKeys = useMemo(() => resolveDailyComparisonKeys(metricType), [metricType]);
  const profiles = useMemo(() => mapAnalyticsProfiles(data?.baselineProfiles), [data?.baselineProfiles]);

  useEffect(() => {
    try {
      localStorage.setItem('fin-analytics:chart-mode', chartMode);
    } catch {}
  }, [chartMode]);

  // Series visibility toggles for daily chart
  const { visible: chartVisible, toggle: toggleChartSeries } = useChartSeriesToggles(
    'fin-analytics:daily-series',
    { current: true, lastMonth: true, baseline: true }
  );

  // Target modal state
  const [isTargetModalOpen, setIsTargetModalOpen] = useState(false);
  const [targetRevenueInput, setTargetRevenueInput] = useState('');
  const [targetBookingInput, setTargetBookingInput] = useState('');
  const [isSavingTarget, setIsSavingTarget] = useState(false);

  const handleSaveTarget = async () => {
    setIsSavingTarget(true);
    try {
      const revNum = targetRevenueInput.trim() !== '' ? Number(targetRevenueInput) : null;
      const bookNum = targetBookingInput.trim() !== '' ? Number(targetBookingInput) : null;
      await apiRequest('/api/admin/tenant-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          financialTargets: {
            monthlyRevenueTarget: revNum,
            monthlyBookingTarget: bookNum,
          },
        }),
      });
      toast('Target bulanan berhasil disimpan', 'success');
      setIsTargetModalOpen(false);
      fetchAnalytics();
    } catch (err: any) {
      toast(err?.message || 'Gagal menyimpan target', 'error');
    } finally {
      setIsSavingTarget(false);
    }
  };

  // Series visibility toggles for cumulative chart (Q6)
  const {
    visible: cumulativeVisible,
    toggle: toggleCumulativeSeries,
    setAll: setCumulativeAll,
  } = useChartSeriesToggles(
    'fin-analytics:cumulative-series',
    { total: true, new: false, repeat: false, last: true, avg: true, forecast: true, targetPace: true }
  );

  const chartDaily = useMemo(() => mapDailyTrendToChart(data?.dailyTrend || []), [data?.dailyTrend]);
  const chartCumulative = useMemo(
    () => mapCumulativeTrendToChart(data?.cumulativeTrend || []),
    [data?.cumulativeTrend]
  );

  const baselineAvailable = Boolean(data?.baseline?.available);
  const previousMonthAvailable = data?.baseline?.previousMonthAvailable !== false;
  const isForecastAvailable = Boolean(data?.isForecastAvailable);
  const asOfDay = data?.asOfDay ?? data?.forecastSummary?.asOfDay ?? 0;
  const daysInMonth = data?.daysInMonth ?? (asOfDay + (data?.forecastSummary?.daysRemaining ?? 0) || 0);
  const monthPosition = data?.monthPosition;
  // Toggle "Total" dulu tampak aktif tapi tidak bisa diklik saat breakdown
  // menyala (klik = tidak ada efek). Sekarang klik "Total" mengembalikan
  // grafik ke mode total: matikan Pasien Baru & Repeat sekaligus.
  const breakdownActive = Boolean(cumulativeVisible.new || cumulativeVisible.repeat);
  const handleCumulativeToggle = useCallback(
    (key: string) => {
      if (key === 'total' && breakdownActive) {
        setCumulativeAll({ total: true, new: false, repeat: false });
        return;
      }
      toggleCumulativeSeries(key);
    },
    [breakdownActive, setCumulativeAll, toggleCumulativeSeries]
  );

  const currentMonthLabel = data?.monthName
    ? `${capitalizeMonthName(data.monthName)} ${selectedYear}`
    : 'Bulan Ini';
  const prevMonthInfo = data?.baseline?.windowEnd;
  const prevMonthName = prevMonthInfo
    ? formatWibDate(new Date(Date.UTC(prevMonthInfo.year, prevMonthInfo.month - 1, 15)), { month: 'short' })
    : 'Bulan Lalu';
  const prevMonthLabel = prevMonthInfo ? `${prevMonthName} ${prevMonthInfo.year}` : 'Bulan Lalu';

  const windowStartInfo = data?.baseline?.windowStart;
  const startMonthName = windowStartInfo
    ? formatWibDate(new Date(Date.UTC(windowStartInfo.year, windowStartInfo.month - 1, 15)), { month: 'short' })
    : '';
  const baselineLabel = windowStartInfo && prevMonthInfo
    ? `Rata-rata (${startMonthName}–${prevMonthName})`
    : `Rata-rata ${data?.baseline?.monthsUsed ?? 6} Bln`;

  const chartLabels = useMemo(
    () => ({
      current: currentMonthLabel,
      previous: prevMonthLabel,
      baseline: baselineLabel,
    }),
    [currentMonthLabel, prevMonthLabel, baselineLabel]
  );

  const toggleItems: ChartSeriesToggleItem[] = useMemo(
    () => [
      {
        key: 'current',
        label: metricType === 'revenue' ? currentMonthLabel : 'Treatment (Hari Ini)',
        color: chartTheme.accent,
        shape: 'bar',
      },
      {
        key: 'lastMonth',
        label: prevMonthLabel,
        color: 'rgb(var(--c-info))',
        dashed: true,
        shape: 'line',
      },
      {
        key: 'baseline',
        label: baselineLabel,
        color: 'rgb(var(--c-warning))',
        shape: 'line',
        disabled: !baselineAvailable,
        disabledReason:
          data?.baseline?.reason === 'INSUFFICIENT_HISTORY'
            ? `Riwayat data belum mencukupi (tersedia ${data.baseline.monthsUsed} dari minimal 3 bulan)`
            : data?.baseline?.reason === 'NO_HISTORY'
            ? 'Belum ada riwayat transaksi historis'
            : 'Data baseline tidak tersedia',
      },
    ],
    [metricType, currentMonthLabel, prevMonthLabel, baselineLabel, baselineAvailable, data?.baseline]
  );

  const cumulativeToggleItems: ChartSeriesToggleItem[] = useMemo(
    () => [
      {
        key: 'total',
        label: `${currentMonthLabel} (Total)`,
        color: chartTheme.accent,
        shape: 'area',
      },
      {
        key: 'new',
        label: 'Reservasi Baru',
        color: 'rgb(var(--c-d3))',
        shape: 'line',
      },
      {
        key: 'repeat',
        label: 'Reservasi Repeat',
        color: 'rgb(var(--c-d7))',
        shape: 'line',
      },
      {
        key: 'last',
        label: prevMonthLabel,
        color: 'rgb(var(--c-info))',
        dashed: true,
        shape: 'line',
        disabled: !previousMonthAvailable,
        disabledReason: 'Bulan sebelumnya tidak memiliki transaksi untuk dibandingkan',
      },
      {
        key: 'avg',
        label: data?.baseline
          ? baselineLabel
          : 'Rata-rata Historis',
        color: 'rgb(var(--c-warning))',
        shape: 'line',
        disabled: !baselineAvailable,
        disabledReason:
          data?.baseline?.reason === 'INSUFFICIENT_HISTORY'
            ? `Riwayat data belum mencukupi (tersedia ${data.baseline.monthsUsed} dari minimal 3 bulan)`
            : data?.baseline?.reason === 'NO_HISTORY'
            ? 'Belum ada riwayat transaksi historis'
            : 'Data baseline tidak tersedia',
      },
      {
        key: 'forecast',
        label: 'Proyeksi Akhir Bulan',
        color: chartTheme.series[5],
        dashed: true,
        shape: 'line',
        disabled: !isForecastAvailable,
        disabledReason:
          monthPosition === 'past'
            ? 'Bulan sudah tutup — angka adalah realisasi penuh, bukan proyeksi'
            : monthPosition === 'future'
            ? 'Bulan belum berjalan — proyeksi belum bisa dihitung'
            : daysInMonth > 0 && asOfDay >= daysInMonth
            ? 'Bulan sudah mencapai hari terakhir — tidak ada sisa hari untuk diproyeksikan'
            : 'Proyeksi belum tersedia',
      },
      // Target pace hanya bermakna untuk metrik rupiah; grafik reservasi tidak
      // merender garis ini, jadi tombolnya tidak boleh muncul di mode PAX.
      ...(data?.target?.monthlyRevenueTarget && metricType === 'revenue'
        ? [
            {
              key: 'targetPace',
              label: `Target Pace (${formatCompactRupiah(data.target.monthlyRevenueTarget)})`,
              color: 'rgb(var(--c-danger))',
              dashed: true,
              shape: 'line' as const,
            },
          ]
        : []),
    ],
    [
      currentMonthLabel,
      prevMonthLabel,
      baselineLabel,
      baselineAvailable,
      data?.baseline,
      data?.target,
      metricType,
      isForecastAvailable,
      monthPosition,
      asOfDay,
      daysInMonth,
      previousMonthAvailable,
    ]
  );

  // Fetch monthly analytics data
  const fetchAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        year: String(selectedYear),
        month: String(selectedMonth),
      });
      if (baselineMonths !== 'auto') {
        params.set('baselineMonths', String(baselineMonths));
      }

      const res = await apiRequest<{ success: boolean; data: MonthlyAnalyticsData }>(
        `/api/admin/financial-analytics?${params.toString()}`
      );
      if (res.success && res.data) {
        setData(res.data);
      }
    } catch (err: any) {
      toast(err.message || 'Gagal memuat data analitik transaksi.', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedYear, selectedMonth, baselineMonths, toast]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  // Handle month selection buttons
  const setMonthOffset = (offset: number) => {
    const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() + offset, 1));
    setSelectedYear(d.getUTCFullYear());
    setSelectedMonth(d.getUTCMonth() + 1);
  };

  const isCurrentMonth = selectedYear === now.getFullYear() && selectedMonth === now.getMonth() + 1;
  const isLastMonth =
    (selectedYear === now.getFullYear() && selectedMonth === now.getMonth()) ||
    (now.getMonth() === 0 && selectedMonth === 12 && selectedYear === now.getFullYear() - 1);

  // Handle Export CSV — memakai kontrak yang sama dengan apiRequest
  // (tenant header + cookie sesi), bukan fetch mentah tanpa identitas.
  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const response = await apiFetchRaw(
        `/api/admin/financial-analytics/export?year=${selectedYear}&month=${selectedMonth}`
      );

      if (!response.ok) {
        throw new Error('Gagal mengunduh rekap spreadsheet');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rekap-transaksi-${selectedYear}-${String(selectedMonth).padStart(2, '0')}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      toast('Rekap CSV transaksi berhasil diunduh!', 'success');
    } catch (err: any) {
      toast(err.message || 'Gagal mengekspor data transaksi.', 'error');
    } finally {
      setExporting(false);
    }
  };

  // Filtered transactions for table
  const filteredTransactions = (data?.transactions || []).filter((tx) => {
    if (statusFilter !== 'ALL' && tx.paymentStatus !== statusFilter) {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = tx.customerName.toLowerCase().includes(q);
      const matchService = tx.treatmentDetail.toLowerCase().includes(q);
      const matchStaff = tx.assignedStaffName.toLowerCase().includes(q);
      const matchLoc = tx.location.toLowerCase().includes(q);
      const matchId = tx.id.toLowerCase().includes(q);
      if (!matchName && !matchService && !matchStaff && !matchLoc && !matchId) return false;
    }
    return true;
  });

  const kpi = data?.kpi || {
    totalRevenue: 0,
    realizedRevenue: 0,
    scheduledRevenue: 0,
    grossRevenue: 0,
    totalDiscount: 0,
    serviceRevenue: 0,
    realizedServiceRevenue: 0,
    realizedLunasRevenue: 0,
    realizedPendingRevenue: 0,
    lunasRevenue: 0,
    pendingRevenue: 0,
    totalBookings: 0,
    activeBookings: 0,
    nonCancelledBookings: 0,
    realizedBookings: 0,
    scheduledBookings: 0,
    overdueBookings: 0,
    completedBookings: 0,
    upcomingBookings: 0,
    cancelledBookings: 0,
    cancellationRate: 0,
    aov: 0,
    repeatCustomersCount: 0,
    newCustomersCount: 0,
    repeatRatePercentage: 0,
    totalDeliveryFee: 0,
  };

  // Target progress & required pace harus memakai realisasi s/d hari ini,
  // bukan total booking sebulan (yang masih memuat jadwal mendatang).
  // Sumber kanonis: kpi.realizedRevenue (backend), bukan hack forecastSummary.
  const realizedRevenue = kpi.realizedRevenue;

  return (
    <div className="space-y-6 animate-fadeIn pb-12">
      {/* Top Header & Time Controls */}
      <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2.5">
            <div className="h-10 w-10 rounded-xl bg-accent text-accent-ink flex items-center justify-center shadow-xs">
              <TrendingUp size={22} />
            </div>
            <div>
              <h1 className="text-xl font-bold text-ink tracking-tight">
                Transaksi & Pendapatan
              </h1>
              <p className="text-xs text-ink-2 mt-0.5">
                Rekap performa omset, tren pendapatan harian, dan buku besar reservasi klinik.
              </p>
            </div>
          </div>
        </div>

        {/* Month Selector Controls & Export */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Quick Month Filter Pills */}
          <div className="inline-flex p-1 rounded-xl bg-fill-1 border border-divider">
            <button
              onClick={() => setMonthOffset(0)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                isCurrentMonth
                  ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                  : 'text-ink-2 hover:text-ink'
              }`}
            >
              Bulan Ini
            </button>
            <button
              onClick={() => setMonthOffset(-1)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                isLastMonth
                  ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                  : 'text-ink-2 hover:text-ink'
              }`}
            >
              Bulan Lalu
            </button>
          </div>

          {/* Month & Year Combined Dropdown */}
          <div className="flex items-center space-x-1.5 bg-surface border border-divider rounded-xl px-2 py-1 shadow-xs">
            <Calendar size={14} className="text-accent ml-1 shrink-0" />
            <select
              value={`${selectedYear}-${String(selectedMonth).padStart(2, '0')}`}
              onChange={(e) => {
                const [y, m] = e.target.value.split('-').map(Number);
                setSelectedYear(y);
                setSelectedMonth(m);
              }}
              className="bg-transparent text-xs font-bold text-ink focus:outline-none cursor-pointer py-1"
            >
              {Array.from({ length: 24 }, (_, i) => {
                const d = new Date();
                d.setMonth(d.getMonth() - 11 + i);
                const y = d.getFullYear();
                const m = d.getMonth() + 1;
                const label = formatMonthYearWib(y, m - 1);
                return (
                  <option key={`${y}-${m}`} value={`${y}-${String(m).padStart(2, '0')}`}>
                    {label}
                  </option>
                );
              })}
            </select>
          </div>

          {/* Export CSV Button */}
          <button
            aria-label="Unduh rekap transaksi (CSV)"
            onClick={handleExportCsv}
            disabled={exporting || loading}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-accent hover:bg-accent disabled:opacity-50 text-on-solid text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer"
            title="Unduh rekap transaksi dalam format CSV"
          >
            <FileSpreadsheet size={15} />
            <span>{exporting ? 'Mengunduh...' : 'Export CSV'}</span>
          </button>

          {/* Cross Link to Marketing Performance */}
          <Link
            to="/admin/meta-click-catcher"
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-surface hover:bg-surface-2 border border-divider text-ink text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer"
            title="Lihat Performa Marketing & Atribusi Meta"
          >
            <MousePointerClick size={14} className="text-accent" />
            <span>CAC/ROAS &amp; Cohort &rarr;</span>
          </Link>

          {/* Atur Target Button */}
          <button
            type="button"
            onClick={() => {
              setTargetRevenueInput(data?.target?.monthlyRevenueTarget ? String(data.target.monthlyRevenueTarget) : '');
              setTargetBookingInput(data?.target?.monthlyBookingTarget ? String(data.target.monthlyBookingTarget) : '');
              setIsTargetModalOpen(true);
            }}
            className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-surface hover:bg-surface-2 border border-divider text-ink text-xs font-bold shadow-xs transition active:scale-95 cursor-pointer"
            title="Atur Target Finansial Bulanan"
          >
            <Target size={14} className="text-accent" />
            <span>{data?.target?.monthlyRevenueTarget ? 'Target Bulanan' : 'Atur Target'}</span>
          </button>

          {/* Refresh Button */}
          <button
            aria-label="Muat Ulang Data"
            onClick={fetchAnalytics}
            disabled={loading}
            className="p-2 rounded-xl bg-surface border border-divider text-ink-2 hover:text-ink dark:hover:text-ink hover:bg-fill-1 transition shadow-xs disabled:opacity-50 cursor-pointer"
            title="Muat Ulang Data"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin text-accent' : ''} />
          </button>
        </div>
      </div>

      {/* Tab Navigation: Keuangan vs Insentif Retensi Bidan */}
      <div className="flex border-b border-divider gap-1 sm:gap-2">
        <button
          onClick={() => setActiveTab('keuangan')}
          className={`pb-3 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-2 cursor-pointer ${
            activeTab === 'keuangan'
              ? 'border-accent text-accent'
              : 'border-transparent text-ink-2 hover:text-ink'
          }`}
        >
          <TrendingUp size={16} />
          <span>Keuangan & Transaksi</span>
        </button>
        <button
          onClick={() => setActiveTab('retensi')}
          className={`pb-3 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-2 cursor-pointer ${
            activeTab === 'retensi'
              ? 'border-accent text-accent'
              : 'border-transparent text-ink-2 hover:text-ink'
          }`}
        >
          <UserCheck size={16} />
          <span>Insentif Retensi Bidan</span>
        </button>
        <button
          onClick={() => setActiveTab('heatmap')}
          className={`pb-3 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-2 cursor-pointer ${
            activeTab === 'heatmap'
              ? 'border-accent text-accent'
              : 'border-transparent text-ink-2 hover:text-ink'
          }`}
        >
          <Grid3X3 size={16} />
          <span>Heatmap Treatment</span>
        </button>
      </div>

      {activeTab === 'retensi' ? (
        <RetentionTab year={selectedYear} month={selectedMonth} />
      ) : activeTab === 'heatmap' ? (
        <TreatmentHeatmapTab year={selectedYear} month={selectedMonth} />
      ) : (
        <>
          {/* 4 Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Realized Revenue */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs relative overflow-hidden group hover:border-accent transition">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-ink-2 uppercase tracking-wider">
                Omset Realisasi{' '}
                {monthPosition === 'current' && asOfDay > 0 ? `(s/d Tgl ${asOfDay})` : ''}
              </p>
              <h3 className="text-2xl font-black text-ink mt-1.5 tracking-tight">
                {formatRupiah(kpi.realizedRevenue)}
              </h3>
            </div>
            <div className="h-10 w-10 rounded-xl bg-success-soft text-accent border border-success-line flex items-center justify-center shadow-2xs shrink-0">
              <DollarSign size={20} />
            </div>
          </div>
          <div className="mt-3 pt-3 border-t border-divider dark:border-divider space-y-1 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-ink-2">Terjadwal sisa bulan</span>
              <span className="font-semibold text-info">{formatRupiah(kpi.scheduledRevenue)}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-ink-2"
                title="Realisasi s/d hari ini + reservasi yang sudah terjadwal; belum termasuk proyeksi sisa hari"
              >
                Tercatat (+ terjadwal)
              </span>
              <span className="font-bold text-ink whitespace-nowrap">{formatRupiah(kpi.totalRevenue)}</span>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-divider/60">
              <span className="text-accent font-bold">✓ Lunas: {formatRupiah(kpi.realizedLunasRevenue)}</span>
              <span className="text-warning font-semibold">Tagih: {formatRupiah(kpi.realizedPendingRevenue)}</span>
            </div>
            <p className="text-[10px] text-ink-3 pt-1">
              Belum termasuk proyeksi sisa hari (lihat blok Target &amp; Proyeksi).
            </p>
          </div>
        </div>

        {/* Card 2: Non-cancelled Bookings */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs relative overflow-hidden group hover:border-info transition">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-ink-2 uppercase tracking-wider">
                Reservasi (Non-Batal)
              </p>
              <h3 className="text-2xl font-black text-ink mt-1.5 tracking-tight">
                {kpi.nonCancelledBookings ?? kpi.activeBookings ?? (kpi.totalBookings - kpi.cancelledBookings)}{' '}
                <span className="text-sm font-semibold text-ink-2">Kunjungan</span>
              </h3>
            </div>
            <div className="h-10 w-10 rounded-xl bg-info-soft text-info border border-info-line flex items-center justify-center shadow-2xs shrink-0">
              <CalendarDays size={20} />
            </div>
          </div>
          <div className="mt-3 pt-3 border-t border-divider dark:border-divider space-y-1 text-xs text-ink-2">
            <div className="flex items-center justify-between">
              <span className="text-accent font-semibold">{kpi.completedBookings} Selesai</span>
              <span className="text-info font-semibold">{kpi.upcomingBookings} Terjadwal</span>
            </div>
            <div className="flex items-center justify-between">
              <span className={kpi.overdueBookings > 0 ? 'text-warning font-semibold' : ''}>
                {kpi.overdueBookings} Lewat belum selesai
              </span>
              <span className={kpi.cancelledBookings > 0 ? 'text-danger font-semibold' : ''}>
                {kpi.cancelledBookings} Batal
              </span>
            </div>
          </div>
        </div>

        {/* Card 3: Average Order Value (AOV) */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs relative overflow-hidden group hover:border-violet transition">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-ink-2 uppercase tracking-wider">
                AOV Layanan (Realisasi)
              </p>
              <h3 className="text-2xl font-black text-ink mt-1.5 tracking-tight">
                {formatRupiah(kpi.aov)}
              </h3>
            </div>
            <div className="h-10 w-10 rounded-xl bg-violet-soft text-violet border border-violet-line flex items-center justify-center shadow-2xs shrink-0">
              <ShoppingBag size={20} />
            </div>
          </div>
          <div className="mt-3 pt-3 border-t border-divider dark:border-divider flex items-center justify-between text-xs text-ink-2">
            <span>Nilai layanan bersih ÷ reservasi terjadi (tanpa ongkir &amp; batal)</span>
          </div>
        </div>

        {/* Card 4: Repeat Customer Rate */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs relative overflow-hidden group hover:border-warning transition">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-xs font-bold text-ink-2 uppercase tracking-wider">
                Rasio Reservasi Repeat
              </p>
              <h3 className="text-2xl font-black text-ink mt-1.5 tracking-tight">
                {kpi.repeatRatePercentage}% <span className="text-sm font-semibold text-ink-2">Repeat</span>
              </h3>
            </div>
            <div className="h-10 w-10 rounded-xl bg-warning-soft text-warning border border-warning-line flex items-center justify-center shadow-2xs shrink-0">
              <Users size={20} />
            </div>
          </div>
          <div className="mt-3 pt-3 border-t border-divider dark:border-divider flex items-center justify-between text-xs text-ink-2">
            <span className="text-accent font-semibold">{kpi.repeatCustomersCount} Reservasi Repeat</span>
            <span className="text-info font-semibold">{kpi.newCustomersCount} Reservasi Baru</span>
          </div>
        </div>
      </div>

      {/* Target Bulanan & Risk-Adjusted Forecast Card */}
      <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-divider pb-3">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-accent/10 text-accent flex items-center justify-center font-bold">
              <Target size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ink flex items-center gap-2">
                <span>Target Bulanan &amp; Proyeksi Risiko ({currentMonthLabel})</span>
              </h2>
              <p className="text-[11px] text-ink-3">
                Realisasi berjalan vs target omset, proyeksi tutup bulan, dan skenario risiko pembatalan.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setTargetRevenueInput(data?.target?.monthlyRevenueTarget ? String(data.target.monthlyRevenueTarget) : '');
              setTargetBookingInput(data?.target?.monthlyBookingTarget ? String(data.target.monthlyBookingTarget) : '');
              setIsTargetModalOpen(true);
            }}
            className="px-3 py-1.5 rounded-xl bg-surface hover:bg-surface-2 border border-divider text-ink text-xs font-semibold shadow-xs transition flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
          >
            <Target size={13} className="text-accent" />
            <span>{data?.target?.monthlyRevenueTarget ? 'Ubah Target' : 'Atur Target'}</span>
          </button>
        </div>

        {data?.target?.monthlyRevenueTarget ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
            {/* Kolom 1: Capaian & Gap Target */}
            <div className="p-3 rounded-xl bg-fill-1 border border-divider space-y-1">
              <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Capaian vs Target</span>
              <div className="flex items-baseline gap-2">
                <span className="text-lg font-black text-ink">{formatRupiah(realizedRevenue)}</span>
                <span className="text-xs text-ink-3 font-medium">/ {formatCompactRupiah(data.target.monthlyRevenueTarget)}</span>
              </div>
              <div className="w-full bg-surface rounded-full h-2 overflow-hidden border border-divider/60">
                <div
                  className="bg-accent h-full rounded-full transition-[width] duration-500"
                  style={{ width: `${Math.min(100, Math.round((realizedRevenue / data.target.monthlyRevenueTarget) * 100))}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-ink-2 pt-1">
                <span>Progress: {Math.round((realizedRevenue / data.target.monthlyRevenueTarget) * 100)}% (realisasi s/d hari ini)</span>
                <span className={data.forecastSummary?.gapToTargetRevenue && data.forecastSummary.gapToTargetRevenue > 0 ? 'text-warning font-semibold' : 'text-success font-semibold'}>
                  {data.forecastSummary?.gapToTargetRevenue && data.forecastSummary.gapToTargetRevenue > 0
                    ? `Gap Proyeksi: -${formatCompactRupiah(data.forecastSummary.gapToTargetRevenue)}`
                    : 'Target Tercapai / Surplus'}
                </span>
              </div>
            </div>

            {/* Kolom 2: Laju Kebutuhan Harian */}
            <div className="p-3 rounded-xl bg-fill-1 border border-divider space-y-1">
              <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Kebutuhan Laju Harian</span>
              <div className="flex items-baseline gap-1.5">
                <span className="text-lg font-black text-accent">
                  {data.forecastSummary?.requiredDailyRevenue ? formatRupiah(data.forecastSummary.requiredDailyRevenue) : 'Rp 0'}
                </span>
                <span className="text-xs text-ink-3">/ hari</span>
              </div>
              <p className="text-[11px] text-ink-2">
                Dibutuhkan selama <span className="font-semibold text-ink">{data.forecastSummary?.daysRemaining ?? 0} hari</span> tersisa untuk mencapai target.
              </p>
              {data.target.monthlyBookingTarget && data.forecastSummary?.requiredDailyBookings !== undefined && (
                <div className="text-[11px] text-info font-medium pt-0.5">
                  Target Pasien: butuh {data.forecastSummary.requiredDailyBookings} reservasi / hari
                </div>
              )}
            </div>

            {/* Kolom 3: Skenario Risk-Adjusted */}
            <div className="p-3 rounded-xl bg-fill-1 border border-divider space-y-1">
              <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Proyeksi Berbasis Risiko</span>
              <div className="space-y-1 text-xs pt-0.5">
                <div className="flex items-center justify-between">
                  <span className="text-ink-2">Konservatif ({data.forecastSummary?.cancellationRate ?? 0}% batal historis):</span>
                  <span className="font-bold text-ink">
                    {data.forecastSummary?.conservativeRevenue ? formatRupiah(data.forecastSummary.conservativeRevenue) : '-'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-2">Base (Pacing Normal):</span>
                  <span className="font-bold text-accent">
                    {data.forecastSummary?.baseRevenue ? formatRupiah(data.forecastSummary.baseRevenue) : '-'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-2">Optimis (+5% pace):</span>
                  <span className="font-bold text-success">
                    {data.forecastSummary?.optimisticRevenue ? formatRupiah(data.forecastSummary.optimisticRevenue) : '-'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Target belum diatur, tetapi proyeksi tutup bulan tetap dihitung
                dari baseline+pace. Dulu seluruh angka proyeksi disembunyikan
                di kondisi ini sehingga angkanya hilang tanpa penjelasan. */}
            <div className="p-3 rounded-xl bg-fill-1 border border-divider text-xs text-ink-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span>
                Target bulanan belum ditetapkan, jadi kolom capaian target tidak bisa dihitung. Proyeksi
                tutup bulan di bawah tetap memakai baseline historis + pace bulan berjalan.
              </span>
              <button
                type="button"
                onClick={() => {
                  setTargetRevenueInput('');
                  setTargetBookingInput('');
                  setIsTargetModalOpen(true);
                }}
                className="px-3 py-1.5 rounded-lg bg-accent text-accent-ink font-bold text-xs shrink-0 self-start sm:self-auto cursor-pointer"
              >
                Tetapkan Target Sekarang
              </button>
            </div>

            {isForecastAvailable && data?.forecastSummary ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Kolom 1: Proyeksi Tutup Bulan */}
                <div className="p-3 rounded-xl bg-fill-1 border border-divider space-y-1">
                  <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">
                    Proyeksi Tutup Bulan
                  </span>
                  <div className="flex items-baseline gap-2">
                    <span className="text-lg font-black text-accent">
                      {formatRupiah(data.forecastSummary.projectedEndRevenue ?? 0)}
                    </span>
                    <span className="text-xs text-ink-3 font-medium">
                      ± {Math.round(data.forecastSummary.projectedEndBookings ?? 0)} reservasi
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-2">
                    Realisasi <b className="text-ink">{formatRupiah(realizedRevenue)}</b> s/d Tgl{' '}
                    {data.forecastSummary.asOfDay} · sisa{' '}
                    <span className="font-semibold text-ink">
                      {data.forecastSummary.daysRemaining} hari
                    </span>
                  </p>
                  <p className="text-[11px] text-ink-3">
                    Basis baseline {data.baseline?.monthsUsed ?? 0} bulan × pace{' '}
                    {(data.forecastSummary.pacingFactor ?? 0).toFixed(2)}×
                  </p>
                </div>

                {/* Kolom 2: Skenario Risk-Adjusted */}
                <div className="p-3 rounded-xl bg-fill-1 border border-divider space-y-1">
                  <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">
                    Proyeksi Berbasis Risiko
                  </span>
                  <div className="space-y-1 text-xs pt-0.5">
                    <div className="flex items-center justify-between">
                      <span className="text-ink-2">
                        Konservatif ({data.forecastSummary.cancellationRate ?? 0}% batal historis):
                      </span>
                      <span className="font-bold text-ink">
                        {data.forecastSummary.conservativeRevenue
                          ? formatRupiah(data.forecastSummary.conservativeRevenue)
                          : '-'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-2">Base (Pacing Normal):</span>
                      <span className="font-bold text-accent">
                        {data.forecastSummary.baseRevenue
                          ? formatRupiah(data.forecastSummary.baseRevenue)
                          : '-'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-ink-2">Optimis (+5% pace):</span>
                      <span className="font-bold text-success">
                        {data.forecastSummary.optimisticRevenue
                          ? formatRupiah(data.forecastSummary.optimisticRevenue)
                          : '-'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs text-ink-3 px-1">
                Proyeksi tutup bulan belum bisa dihitung untuk periode ini (baseline historis belum
                mencukupi atau bulan belum berjalan).
              </p>
            )}
          </div>
        )}
      </div>

      {/* Daily / Cumulative Revenue & Bookings Analytics Chart Block */}
      <div className="bg-surface p-4 sm:p-6 rounded-2xl border border-divider shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-base font-bold text-ink flex items-center gap-2">
                <BarChart2 size={18} className="text-accent" />
                <span>
                  {chartMode === 'cumulative'
                    ? describeCumulativeTitle(monthPosition, data?.monthName, selectedYear)
                    : metricType === 'bookings'
                    ? `Kepadatan Treatment Harian (${capitalizeMonthName(data?.monthName) || 'Bulan Ini'} ${selectedYear})`
                    : `Histori Pendapatan Harian (${capitalizeMonthName(data?.monthName) || 'Bulan Ini'} ${selectedYear})`}
                </span>
              </h2>
              <MetricBasisBadge {...(data?.revenueBasis || { basis: 'booking_date', label: 'Basis tanggal treatment' })} />
            </div>
            <p className="text-xs text-ink-2 mt-0.5">
              {chartMode === 'cumulative'
                ? monthPosition === 'past'
                  ? 'Realisasi penuh bulan yang sudah tutup, dengan pembanding bulan sebelumnya & baseline historis'
                  : monthPosition === 'future'
                  ? 'Belum ada realisasi — hanya pembanding historis yang ditampilkan'
                  : `Realisasi s/d Tgl ${asOfDay || '—'} + proyeksi sisa bulan, dengan pembanding historis`
                : `Grafik persebaran harian diskrit (Tgl 1 s/d ${data?.dailyTrend?.length || 30})`}
            </p>
            {chartMode === 'cumulative' && (
              <p className="text-[11px] text-ink-3 mt-1">
                {describeForecastMethod(
                  data?.forecastSummary?.method,
                  metricType === 'revenue'
                    ? data?.forecastSummary?.pacingFactor
                    : data?.forecastSummary?.pacingFactorBookings
                )}
                {monthPosition === 'current' && isForecastAvailable && (
                  <>
                    {' '}· Data realisasi s/d Tgl {asOfDay} · sisa {data?.forecastSummary?.daysRemaining ?? 0} hari
                  </>
                )}
              </p>
            )}
          </div>

          {/* Mode & Filter Controls */}
          <div className="flex flex-wrap items-center gap-2">
            {/* 1. Mode Switcher (Akumulasi vs Harian) */}
            <div className="inline-flex p-0.5 rounded-xl bg-fill-1 border border-divider text-xs">
              <button
                type="button"
                onClick={() => setChartMode('cumulative')}
                aria-pressed={chartMode === 'cumulative'}
                className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                  chartMode === 'cumulative'
                    ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                {monthPosition === 'past'
                  ? 'Akumulasi Penuh'
                  : monthPosition === 'future'
                  ? 'Belum Berjalan'
                  : 'Akumulasi MTD'}
              </button>
              <button
                type="button"
                onClick={() => setChartMode('daily')}
                aria-pressed={chartMode === 'daily'}
                className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                  chartMode === 'daily'
                    ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                Tren Harian
              </button>
            </div>

            {/* 2. Metric Switcher (Nilai Booking vs Reservasi) */}
            <MetricTypeSwitch value={metricType} onChange={setMetricType} />

            {/* 3. Baseline Months Selector (Auto/3/6/12) */}
            <div className="inline-flex p-0.5 rounded-xl bg-fill-1 border border-divider text-xs items-center gap-1">
              <span className="text-[11px] font-semibold text-ink-3 px-1.5">Baseline:</span>
              <button
                type="button"
                onClick={() => setBaselineMonths('auto')}
                aria-pressed={baselineMonths === 'auto'}
                className={`px-2 py-1 rounded-lg font-bold transition cursor-pointer text-[11px] ${
                  baselineMonths === 'auto'
                    ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                    : 'text-ink-2 hover:text-ink'
                }`}
                title={`Konfigurasi otomatis klinik (${data?.baseline?.monthsRequested ?? 6} bulan)`}
              >
                {baselineMonths === 'auto' ? `Auto (${data?.baseline?.monthsRequested ?? 6} Bln)` : 'Auto'}
              </button>
              <button
                type="button"
                onClick={() => setBaselineMonths(3)}
                aria-pressed={baselineMonths === 3}
                className={`px-2 py-1 rounded-lg font-bold transition cursor-pointer text-[11px] ${
                  baselineMonths === 3
                    ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                3 Bln
              </button>
              <button
                type="button"
                onClick={() => setBaselineMonths(6)}
                aria-pressed={baselineMonths === 6}
                className={`px-2 py-1 rounded-lg font-bold transition cursor-pointer text-[11px] ${
                  baselineMonths === 6
                    ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                6 Bln
              </button>
              <button
                type="button"
                onClick={() => setBaselineMonths(12)}
                aria-pressed={baselineMonths === 12}
                className={`px-2 py-1 rounded-lg font-bold transition cursor-pointer text-[11px] ${
                  baselineMonths === 12
                    ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
                    : 'text-ink-2 hover:text-ink'
                }`}
              >
                12 Bln
              </button>
            </div>
          </div>
        </div>

        {/* Ringkasan proyeksi: angka tutup bulan harus terlihat tanpa membuka tooltip. */}
        {chartMode === 'cumulative' &&
          monthPosition === 'current' &&
          isForecastAvailable &&
          data?.forecastSummary && (
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-fill-1 border border-divider px-3 py-2 text-xs"
              aria-label="Ringkasan proyeksi akhir bulan"
            >
              <span className="font-bold text-ink">Proyeksi tutup bulan</span>
              <span className="text-accent font-bold">
                {metricType === 'revenue'
                  ? formatCompactRupiah(data.forecastSummary.projectedEndRevenue ?? 0)
                  : `${Math.round(data.forecastSummary.projectedEndBookings ?? 0)} reservasi`}
              </span>
              {metricType === 'revenue' ? (
                <>
                  <span className="text-ink-2">
                    Konservatif{' '}
                    <b className="text-ink">
                      {formatCompactRupiah(data.forecastSummary.conservativeRevenue ?? 0)}
                    </b>
                  </span>
                  <span className="text-ink-2">
                    Optimis{' '}
                    <b className="text-ink">
                      {formatCompactRupiah(data.forecastSummary.optimisticRevenue ?? 0)}
                    </b>
                  </span>
                </>
              ) : (
                <span className="text-ink-2">
                  Realisasi <b className="text-ink">{Math.round(data.forecastSummary.bookingsToDate ?? 0)}</b>
                  {' + '}terjadwal <b className="text-ink">{data.kpi?.scheduledBookings ?? 0}</b> reservasi
                </span>
              )}
              <span className="text-ink-3">
                dasar: baseline {data.baseline?.monthsUsed ?? 0} bln × pace{' '}
                {(metricType === 'revenue'
                  ? data.forecastSummary.pacingFactor
                  : data.forecastSummary.pacingFactorBookings
                )?.toFixed(2) ?? '—'}
                ×
                {metricType === 'revenue'
                  ? ` · batal historis ${data.forecastSummary.cancellationRate ?? 0}%`
                  : ' · skenario risiko hanya untuk metrik rupiah'}
              </span>
            </div>
          )}

        {/* Chart Rendering: Cumulative vs Daily */}
        {chartMode === 'cumulative' ? (
          <CumulativeTrendChart
            data={chartCumulative}
            metricType={metricType}
            visible={cumulativeVisible}
            toggleItems={cumulativeToggleItems}
            onToggle={handleCumulativeToggle}
            labels={chartLabels}
            baselineAvailable={baselineAvailable}
            monthsUsed={data?.baseline?.monthsUsed ?? 0}
            monthsRequested={data?.baseline?.monthsRequested ?? 0}
            forecastSummary={data?.forecastSummary}
            scheduledBookings={data?.kpi?.scheduledBookings ?? 0}
          />
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-end">
              <ChartSeriesToggle
                items={toggleItems}
                visible={chartVisible}
                onToggle={toggleChartSeries}
              />
            </div>

            <div className="h-72 w-full pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartDaily} margin={{ top: 10, right: 10, left: 0, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                  <XAxis
                    dataKey="day"
                    tickLine={false}
                    stroke={chartTheme.axis.stroke}
                    fontSize={11}
                    tickFormatter={(d) => `Tgl ${d}`}
                  />
                  <YAxis
                    tickLine={false}
                    stroke={chartTheme.axis.stroke}
                    fontSize={11}
                    width={72}
                    tickFormatter={dailyKeys.axisTick}
                  />
                  <Tooltip
                    content={
                      <DailyComparisonTooltip
                        labels={chartLabels}
                        baselineAvailable={baselineAvailable}
                        showBookings={true}
                        metricType={metricType}
                      />
                    }
                  />
                  {chartVisible.current && (
                    metricType === 'revenue' ? (
                      <>
                        <Bar dataKey="lunasRevenue" stackId="a" fill={chartTheme.accent} radius={[0, 0, 0, 0]} />
                        <Bar dataKey="pendingRevenue" stackId="a" fill={chartTheme.series[3]} radius={[4, 4, 0, 0]} />
                      </>
                    ) : (
                      <Bar dataKey="bookings" fill={chartTheme.accent} radius={[4, 4, 0, 0]} />
                    )
                  )}
                  {chartVisible.lastMonth && (
                    <Line
                      type="monotone"
                      dataKey={dailyKeys.lastMonth}
                      name="Bulan Lalu"
                      stroke="rgb(var(--c-info))"
                      strokeWidth={2}
                      strokeDasharray="4 4"
                      dot={false}
                      connectNulls={false}
                    />
                  )}
                  {chartVisible.baseline && baselineAvailable && (
                    <Line
                      type="monotone"
                      dataKey={dailyKeys.baseline}
                      name="Rata-rata Baseline"
                      stroke="rgb(var(--c-warning))"
                      strokeWidth={2.5}
                      dot={false}
                      connectNulls={false}
                    />
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* Catatan Kaki Chart & Konteks Baseline */}
            <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between text-[11px] text-ink-3 border-t border-divider gap-1">
              <span>
                * Mode{' '}
                {describeBaselineMode(data?.baseline?.mode, data?.baseline?.smoothingWindowDays)}{' '}
                ·{' '}
                {data?.baseline?.available
                  ? `Basis data ${data.baseline.monthsUsed} dari ${data.baseline.monthsRequested} bulan historis`
                  : 'Baseline dinonaktifkan (riwayat belum mencukupi)'}
              </span>
              <span className="italic">Garis putus-putus & kurva adalah pembanding historis, bukan target mutlak.</span>
            </div>

            {/* Tren Pertumbuhan Multi-Bulan (Growth 3, 6, 12 Bulan) */}
            <div className="pt-4 border-t border-divider">
              <MultiMonthGrowthCard metricType={metricType} initialMonths={6} />
            </div>

            {/* Profil Kepadatan Hari & Rata-rata per Tanggal */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 pt-4 border-t border-divider">
              <WeekdayProfileCard
                profiles={profiles}
                metricType={metricType}
                isLoading={loading}
              />
              <DayOfMonthProfileCard
                profiles={profiles}
                metricType={metricType}
                isLoading={loading}
              />
            </div>
          </div>
        )}
      </div>

      {/* Grid 2 Columns: Breakdowns & Leaderboards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Category Breakdown (Donut Chart) */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs space-y-4">
          <h2 className="text-sm font-bold text-ink flex items-center gap-2">
            <PieIcon size={16} className="text-accent" />
            <span>Kategori Layanan</span>
          </h2>
          <div className="h-56 w-full">
            {data?.categoryBreakdown && data.categoryBreakdown.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.categoryBreakdown}
                    cx="50%"
                    cy="50%"
                    innerRadius={50}
                    outerRadius={80}
                    paddingAngle={4}
                    dataKey="revenue"
                    nameKey="label"
                  >
                    {data.categoryBreakdown.map((_, index) => (
                      <Cell key={`cell-${index}`} fill={CATEGORY_COLORS[index % CATEGORY_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(val: any) => [formatRupiah(Number(val)), 'Nilai Booking']}
                  />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-ink-3">
                Belum ada transaksi di bulan ini
              </div>
            )}
          </div>
          <div className="space-y-1.5 pt-2 border-t border-divider dark:border-divider text-xs">
            {(data?.categoryBreakdown || []).map((cat, idx) => (
              <div key={idx} className="flex items-center justify-between text-xs">
                <div className="flex items-center space-x-2">
                  <div
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: CATEGORY_COLORS[idx % CATEGORY_COLORS.length] }}
                  />
                  <span className="font-semibold text-ink truncate max-w-[120px]">
                    {cat.label}
                  </span>
                </div>
                <div className="text-right font-mono">
                  <span className="font-bold text-ink">{formatCompactRupiah(cat.revenue)}</span>
                  <span className="text-ink-3 ml-1.5 text-[11px]">({cat.percentage}%)</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Middle: Payment Methods & Top Services */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs space-y-4">
          <h2 className="text-sm font-bold text-ink flex items-center gap-2">
            <CreditCard size={16} className="text-accent" />
            <span>Metode Pembayaran & Kolektibilitas</span>
          </h2>
          <div className="space-y-2.5">
            {(data?.paymentBreakdown || []).map((pay, idx) => (
              <div key={idx} className="space-y-1">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-semibold text-ink flex items-center gap-1.5 min-w-0">
                    <span
                      className={`text-[9px] font-bold px-1 py-0.5 rounded shrink-0 ${
                        pay.kind === 'INSTRUMENT'
                          ? 'bg-info-soft text-info border border-info-line'
                          : 'bg-warning-soft text-warning border border-warning-line'
                      }`}
                    >
                      {pay.kind === 'INSTRUMENT' ? 'INSTRUMEN' : 'STATUS'}
                    </span>
                    <span className="truncate">{pay.label}</span>
                  </span>
                  <span className="font-mono font-bold text-accent shrink-0">
                    {formatRupiah(pay.revenue)} ({pay.percentage}%)
                  </span>
                </div>
                <div className="h-2 w-full bg-fill-1 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-[width] duration-300"
                    style={{
                      width: `${pay.percentage}%`,
                      backgroundColor: PAYMENT_COLORS[idx % PAYMENT_COLORS.length],
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
          <p className="text-[10px] text-ink-3">
            INSTRUMEN = alat bayar reservasi lunas · STATUS = tagihan belum lunas (bukan metode bayar).
          </p>

          <div className="pt-4 border-t border-divider dark:border-divider space-y-3">
            <h3 className="text-xs font-bold text-ink-2 uppercase tracking-wider">
              Top Layanan (Kontribusi Omset)
            </h3>
            <div className="space-y-2">
              {(data?.topServices || []).slice(0, 4).map((s, idx) => (
                <div key={idx} className="flex items-center justify-between text-xs bg-surface-2 p-2 rounded-xl border border-divider">
                  <div className="flex items-center space-x-2 min-w-0 pr-2">
                    <span className="h-5 w-5 rounded-full bg-accent-soft text-accent flex items-center justify-center font-bold text-[10px] shrink-0">
                      {idx + 1}
                    </span>
                    <span className="font-semibold text-ink truncate">{cleanTreatmentName(stripBufferMetadata(s.serviceName))}</span>
                  </div>
                  <span className="font-bold text-accent shrink-0 font-mono text-[11px]">
                    {s.count} {s.basis === 'ITEM' ? 'item' : 'kunjungan'} ({formatCompactRupiah(s.estimatedRevenue)})
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Staff Leaderboard */}
        <div className="bg-surface p-4 sm:p-5 rounded-2xl border border-divider shadow-xs space-y-4">
          <h2 className="text-sm font-bold text-ink flex items-center gap-2">
            <Award size={16} className="text-accent" />
            <span>Leaderboard Terapis</span>
          </h2>
          <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
            {data?.staffPerformance && data.staffPerformance.length > 0 ? (
              data.staffPerformance.map((staff, idx) => (
                <div
                  key={staff.staffId}
                  className="flex items-center justify-between p-2.5 bg-surface-2 hover:bg-accent-soft/40 dark:hover:bg-fill-1 rounded-xl border border-divider transition"
                >
                  <div className="flex items-center space-x-2.5 min-w-0 pr-2">
                    <div className={`h-8 w-8 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                      idx === 0
                        ? 'bg-warning-soft text-warning border border-warning-line shadow-2xs'
                        : idx === 1
                        ? 'bg-fill-2 text-ink'
                        : 'bg-fill-2 text-ink-2'
                    }`}>
                      {idx + 1}
                    </div>
                    <div className="min-w-0">
                      <h4 className="font-bold text-xs text-ink truncate">
                        {staff.staffName}
                      </h4>
                      <p className="text-[10px] text-ink-2">
                        {staff.completedBookings} / {staff.totalBookings} kunjungan
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-bold text-xs text-accent font-mono">
                      {formatCompactRupiah(staff.revenueGenerated)}
                    </p>
                  </div>
                </div>
              ))
            ) : (
              <div className="text-center py-8 text-xs text-ink-3">
                Belum ada data penugasan terapis
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Transaction Ledger Table */}
      <div className="bg-surface rounded-2xl border border-divider shadow-xs overflow-hidden space-y-4">
        {/* Table Controls */}
        <div className="p-4 sm:p-5 border-b border-divider flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-ink-3">
              <Search size={14} />
            </span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari pasien, ID, menu, atau terapis..."
              className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-fill-1 border-0 text-ink placeholder:text-ink-3 text-xs focus:outline-none focus:ring-2 focus:ring-accent min-h-[38px]"
            />
          </div>

          <div className="flex items-center space-x-1.5 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
            <button
              onClick={() => setStatusFilter('ALL')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer ${
                statusFilter === 'ALL'
                  ? 'bg-accent text-accent-ink shadow-xs'
                  : 'bg-fill-1 text-ink-2 hover:bg-fill-2 dark:hover:bg-fill-2'
              }`}
            >
              Semua ({(data?.transactions || []).length})
            </button>
            <button
              onClick={() => setStatusFilter('LUNAS')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer ${
                statusFilter === 'LUNAS'
                  ? 'bg-accent text-accent-ink shadow-xs'
                  : 'bg-fill-1 text-ink-2 hover:bg-fill-2 dark:hover:bg-fill-2'
              }`}
            >
              ✓ Lunas
            </button>
            <button
              onClick={() => setStatusFilter('TAGIH_DI_TEMPAT')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer ${
                statusFilter === 'TAGIH_DI_TEMPAT'
                  ? 'bg-accent text-accent-ink shadow-xs'
                  : 'bg-fill-1 text-ink-2 hover:bg-fill-2 dark:hover:bg-fill-2'
              }`}
            >
              ⏳ Tagih di Tempat
            </button>
            <button
              onClick={() => setStatusFilter('SELESAI_BELUM_VERIFIKASI')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer ${
                statusFilter === 'SELESAI_BELUM_VERIFIKASI'
                  ? 'bg-accent text-accent-ink shadow-xs'
                  : 'bg-fill-1 text-ink-2 hover:bg-fill-2 dark:hover:bg-fill-2'
              }`}
            >
              Selesai: Belum Verifikasi
            </button>
          </div>
        </div>

        {/* Mobile Card Stack (< md) */}
        <div className="md:hidden divide-y divide-divider">
          {loading ? (
            <div className="py-8 text-center text-ink-3 text-xs">
              <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent mb-2"></div>
              <p>Memuat buku besar transaksi...</p>
            </div>
          ) : filteredTransactions.length === 0 ? (
            <div className="py-8 text-center text-ink-3 text-xs px-4">
              Tidak ada catatan transaksi yang sesuai dengan filter.
            </div>
          ) : (
            filteredTransactions.map((tx) => (
              <div
                key={`mobile-tx-${tx.id}`}
                onClick={() => setSelectedTx(tx)}
                className="p-4 space-y-2.5 bg-surface hover:bg-surface-2 transition-colors cursor-pointer active:scale-[0.99] touch-manipulation"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-[11px] text-ink-3 flex items-center gap-1">
                      <Clock size={11} className="text-accent" />
                      <span>
                        {tx.bookingDate
                          ? formatWib(tx.bookingDate, {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '-'}
                      </span>
                    </span>
                    <h3 className="font-bold text-sm text-ink mt-0.5 flex items-center gap-1.5">
                      <span>{tx.customerName}</span>
                      {tx.isRepeatOrder && (
                        <span className="px-1.5 py-0.2 rounded text-[9px] font-bold bg-accent-soft text-accent border border-divider dark:border-accent/30">
                          Repeat
                        </span>
                      )}
                    </h3>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="font-extrabold text-sm text-accent block font-mono">
                      {formatRupiah(tx.totalFee)}
                    </span>
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-[9px] font-bold mt-1 ${getLedgerPaymentClass(
                        tx.paymentStatus
                      )}`}
                    >
                      {getLedgerPaymentLabel(tx.paymentStatus)}
                    </span>
                  </div>
                </div>

                <div className="text-xs text-ink-2 line-clamp-1 font-medium">
                  {(() => {
                    const clean = stripBufferMetadata(tx.treatmentDetail);
                    return clean.split(/\s*\+\s*/).map((s) => cleanTreatmentName(s)).join(' + ') || clean;
                  })()}
                </div>

                <div className="flex items-center justify-between text-[11px] text-ink-3 pt-1 border-t border-divider dark:border-divider dark:border-divider">
                  <span className="truncate">
                    Terapis: <strong className="text-ink">{resolveStaffName(tx) || 'Belum ditugaskan'}</strong>
                  </span>
                  <span className="truncate">{tx.location || '-'}</span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table (>= md) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs text-ink">
            <thead className="bg-surface-2 text-ink-2 uppercase text-[10px] font-bold border-b border-divider">
              <tr>
                <th className="py-3 px-4">Tanggal & Jam</th>
                <th className="py-3 px-4">Pasien</th>
                <th className="py-3 px-4">Layanan</th>
                <th className="py-3 px-4">Terapis</th>
                <th className="py-3 px-4">Lokasi</th>
                <th className="py-3 px-4 text-right">Total Tagihan</th>
                <th className="py-3 px-4">Status Bayar</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-ink-3">
                    <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent mb-2"></div>
                    <p>Memuat buku besar transaksi...</p>
                  </td>
                </tr>
              ) : filteredTransactions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-ink-3">
                    Tidak ada catatan transaksi yang sesuai dengan filter.
                  </td>
                </tr>
              ) : (
                filteredTransactions.map((tx) => (
                  <tr
                    key={tx.id}
                    onClick={() => setSelectedTx(tx)}
                    className="hover:bg-surface-2 transition-colors cursor-pointer group"
                  >
                    <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px]">
                      {tx.bookingDate
                        ? formatWib(tx.bookingDate, {
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : '-'}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-bold text-ink group-hover:text-accent transition">
                        {tx.customerName}
                      </div>
                      <div className="text-[10px] text-ink-3 font-mono">
                        {tx.customerPhoneMasked}
                        {tx.isRepeatOrder && (
                          <span className="ml-1 text-accent font-bold">● Repeat</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 max-w-xs">
                      <div className="font-semibold text-ink truncate" title={stripBufferMetadata(tx.treatmentDetail)}>
                        {(() => {
                          const clean = stripBufferMetadata(tx.treatmentDetail);
                          return clean.split(/\s*\+\s*/).map((s) => cleanTreatmentName(s)).join(' + ') || clean;
                        })()}
                      </div>
                      <div className="text-[10px] text-ink-2">
                        Kategori: {tx.category}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="font-semibold text-accent">
                        {tx.assignedStaffName}
                      </span>
                    </td>
                    <td className="py-3 px-4 max-w-xs truncate text-ink-2">
                      {tx.location}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-right font-mono font-bold text-ink">
                      {formatRupiah(tx.totalFee)}
                      {tx.discountAmount > 0 && (
                        <div className="text-[10px] text-danger font-normal">
                          Diskon: −{formatRupiah(tx.discountAmount)}
                        </div>
                      )}
                      {tx.deliveryFee > 0 && (
                        <div className="text-[10px] text-ink-3 font-normal">
                          Ongkir: {formatRupiah(tx.deliveryFee)}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${getLedgerPaymentClass(
                          tx.paymentStatus
                        )}`}
                      >
                        {tx.paymentStatus === 'LUNAS'
                          ? `✓ Lunas${tx.paymentMethod ? ` (${tx.paymentMethod})` : ''}`
                          : `⏳ ${getLedgerPaymentLabel(tx.paymentStatus)}`}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}

      {/* Transaction Detail Modal */}
      {selectedTx && (
        <Modal
          open
          onClose={() => setSelectedTx(null)}
          size="lg"
          title={
            <span className="flex items-center gap-2">
              <FileSpreadsheet size={18} className="text-accent" aria-hidden="true" />
              <span>Rincian Transaksi</span>
            </span>
          }
          subtitle={selectedTx.id}
          footer={
            <button
              onClick={() => setSelectedTx(null)}
              className="px-4 py-2 rounded-xl bg-accent text-accent-ink text-xs font-bold hover:bg-accent-hover cursor-pointer"
            >
              Tutup
            </button>
          }
        >

            <div className="p-5 space-y-4 text-xs">
              <div className="flex justify-between items-center bg-fill-1 dark:bg-surface-2 p-3 rounded-xl">
                <div>
                  <span className="text-[10px] text-ink-2 uppercase font-bold">No. Reservasi</span>
                  <p className="font-mono font-bold text-ink">{selectedTx.id}</p>
                </div>
                <div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold ${getLedgerPaymentClass(
                      selectedTx.paymentStatus
                    )}`}
                  >
                    {selectedTx.paymentStatus === 'LUNAS'
                      ? '✓ LUNAS'
                      : `⏳ ${getLedgerPaymentLabel(selectedTx.paymentStatus).toUpperCase()}`}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3 bg-surface-2 rounded-xl border border-divider">
                  <span className="text-[10px] text-ink-2 uppercase font-bold">Pasien</span>
                  <p className="font-bold text-sm text-ink mt-0.5">{selectedTx.customerName}</p>
                  <p className="text-ink-3 font-mono text-[11px]">{selectedTx.customerPhoneMasked}</p>
                </div>
                <div className="p-3 bg-surface-2 rounded-xl border border-divider">
                  <span className="text-[10px] text-ink-2 uppercase font-bold">Terapis</span>
                  <p className="font-bold text-sm text-accent mt-0.5">{selectedTx.assignedStaffName}</p>
                  <p className="text-ink-3 text-[11px]">Penanggung Jawab</p>
                </div>
              </div>

              <div className="p-3 bg-surface-2 rounded-xl border border-divider space-y-1">
                <span className="text-[10px] text-ink-2 uppercase font-bold">Menu Treatment</span>
                <p className="font-semibold text-ink">{(() => {
                  const clean = stripBufferMetadata(selectedTx.treatmentDetail);
                  return clean.split(/\s*\+\s*/).map((s) => cleanTreatmentName(s)).join(' + ') || clean;
                })()}</p>
                <p className="text-[11px] text-ink-3">Kategori: {selectedTx.category}</p>
              </div>

              <div className="p-3 bg-surface-2 rounded-xl border border-divider space-y-1">
                <span className="text-[10px] text-ink-2 uppercase font-bold">Alamat / Lokasi</span>
                <p className="text-ink">{selectedTx.location}</p>
              </div>

              <div className="p-3.5 bg-emerald-50/60 dark:bg-emerald-950/20 rounded-xl border border-emerald-200 dark:border-emerald-800/40 space-y-2">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-ink-2">Biaya Layanan Treatment:</span>
                  <span className="font-mono font-bold text-ink">{formatRupiah(selectedTx.treatmentFee)}</span>
                </div>
                {selectedTx.discountAmount > 0 && (
                  <>
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-ink-2">Diskon:</span>
                      <span className="font-mono font-bold text-danger">
                        −{formatRupiah(selectedTx.discountAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-ink-2">Nilai Layanan Bersih:</span>
                      <span className="font-mono font-bold text-ink">{formatRupiah(selectedTx.netFee)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between items-center text-xs">
                  <span className="text-ink-2">Ongkos Kirim (Transport):</span>
                  <span className="font-mono font-bold text-ink">{formatRupiah(selectedTx.deliveryFee)}</span>
                </div>
                <div className="flex justify-between items-center text-sm font-black text-accent pt-2 border-t border-emerald-200 dark:border-emerald-800/40">
                  <span>TOTAL PEMBAYARAN:</span>
                  <span className="font-mono">{formatRupiah(selectedTx.totalFee)}</span>
                </div>
              </div>
            </div>

        </Modal>
      )}

      {/* Modal Atur Target Finansial */}
      <Modal
        open={isTargetModalOpen}
        onClose={() => setIsTargetModalOpen(false)}
        title={
          <span className="flex items-center gap-2">
            <Target size={18} className="text-accent" aria-hidden="true" />
            <span>Target Finansial Bulanan</span>
          </span>
        }
        subtitle="Atur target omset & booking untuk kalkulasi pace harian"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsTargetModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-surface hover:bg-surface-2 border border-divider text-ink text-xs font-semibold transition cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleSaveTarget}
              disabled={isSavingTarget}
              className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-accent-ink text-xs font-bold transition disabled:opacity-50 cursor-pointer"
            >
              {isSavingTarget ? 'Menyimpan...' : 'Simpan Target'}
            </button>
          </div>
        }
      >
        <div className="p-5 space-y-4 text-xs">
          <p className="text-ink-2">
            Target ini disimpan di setelan tenant dan digunakan sebagai kurva pandu (Target Pace) pada grafik akumulasi serta menghitung kebutuhan omset harian s/d akhir bulan.
          </p>

          <div className="space-y-1.5">
            <label htmlFor="target-revenue-input" className="font-bold text-ink block">
              Target Nilai Booking Bulanan (Rp)
            </label>
            <input
              id="target-revenue-input"
              type="number"
              placeholder="Contoh: 50000000"
              value={targetRevenueInput}
              onChange={(e) => setTargetRevenueInput(e.target.value)}
              className="w-full px-3 py-2 bg-surface border border-divider rounded-xl text-ink font-medium focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <span className="text-[11px] text-ink-3 block">
              Kosongkan jika tidak ingin mematok target nominal rupiah.
            </span>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="target-booking-input" className="font-bold text-ink block">
              Target Jumlah Reservasi Bulanan (Pasien)
            </label>
            <input
              id="target-booking-input"
              type="number"
              placeholder="Contoh: 150"
              value={targetBookingInput}
              onChange={(e) => setTargetBookingInput(e.target.value)}
              className="w-full px-3 py-2 bg-surface border border-divider rounded-xl text-ink font-medium focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <span className="text-[11px] text-ink-3 block">
              Kosongkan jika tidak ingin mematok target kuantitas reservasi.
            </span>
          </div>
        </div>
      </Modal>
    </div>
  );
};
