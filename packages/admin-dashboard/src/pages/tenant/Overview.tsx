import React, { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { refreshApi, getCachedApiResponse } from '../../services/api';
import { 
  MessageSquare, 
  Calendar, 
  DollarSign, 
  TrendingUp, 
  Server, 
  Activity, 
  Layers, 
  RefreshCw,
  AlertTriangle
} from 'lucide-react';
import { 
  ComposedChart,
  Area, 
  Bar,
  Line,
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer
} from 'recharts';
import { emitBootPhase } from '../../lib/bootProgress';
import { APP_VERSION, BUILD_DATE, BUILD_TIME } from '../../config/version';
import { pickNumber, hasChartData, formatRupiah, mapDailyTrendToChart, describeBaselineMode, type DailyChartPoint } from '../../lib/dashboard-metrics';
import { ChartSeriesToggle, type ChartSeriesToggleItem } from '../../components/analytics/ChartSeriesToggle';
import { DailyComparisonTooltip } from '../../components/analytics/DailyComparisonTooltip';
import { MetricTypeSwitch } from '../../components/analytics/MetricTypeSwitch';
import { WeekdayProfileCard } from '../../components/analytics/WeekdayProfileCard';
import { DayOfMonthProfileCard } from '../../components/analytics/DayOfMonthProfileCard';
import { MultiMonthGrowthCard } from '../../components/analytics/MultiMonthGrowthCard';
import { resolveDailyComparisonKeys } from '../../lib/dailyChartSeries';
import { mapAnalyticsProfiles, type DailyMetricType, type AnalyticsProfilesView } from '../../lib/analyticsProfiles';
import { useChartSeriesToggles } from '../../hooks/useChartSeriesToggles';
import { Card } from '../../components/ui/Card';
import { KpiCard } from '../../components/ui/KpiCard';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/PageHeader';
import { useAuth } from '../../contexts/AuthContext';
import { canDo } from '../../config/actionPermissions';
import { formatWibDate } from '../../utils/dateWib';

export const Overview: React.FC = () => {
  const { user } = useAuth();
  const canViewFinancialOverview = canDo(user?.role, 'view_financial_overview');
  const gridStroke = 'rgb(var(--c-divider))';
  
  const cachedHealth = getCachedApiResponse('/api/admin/health');

  const [loading, setLoading] = useState(!cachedHealth);
  const [error, setError] = useState<string | null>(null);
  const [healthData, setHealthData] = useState<any>(() => cachedHealth);
  const [chats, setChats] = useState<number | null>(null);
  const [reservationsToday, setReservationsToday] = useState<number | null>(null);
  const [revenueMonth, setRevenueMonth] = useState<number | null>(null);
  const [aovMonth, setAovMonth] = useState<number | null>(null);
  const [chartData, setChartData] = useState<DailyChartPoint[]>([]);
  const [chartLabel, setChartLabel] = useState('');
  const [baselineMeta, setBaselineMeta] = useState<any>(null);
  const [metricType, setMetricType] = useState<DailyMetricType>('bookings');
  const [baselinePeriod, setBaselinePeriod] = useState<3 | 6>(6);
  const [profiles, setProfiles] = useState<AnalyticsProfilesView | null>(null);
  const dailyKeys = useMemo(() => resolveDailyComparisonKeys(metricType), [metricType]);

  const { visible: chartVisible, toggle: toggleChartSeries } = useChartSeriesToggles(
    'overview:daily-series',
    { current: true, revenue: false, bookings: true, lastMonth: true, baseline: true }
  );

  const baselineAvailable = Boolean(baselineMeta?.available);

  const prevMonthInfo = baselineMeta?.windowEnd;
  const prevMonthName = prevMonthInfo
    ? formatWibDate(new Date(Date.UTC(prevMonthInfo.year, prevMonthInfo.month - 1, 15)), { month: 'short' })
    : 'Bulan Lalu';
  const prevMonthLabel = prevMonthInfo ? `${prevMonthName} ${prevMonthInfo.year}` : 'Bulan Lalu';

  const windowStartInfo = baselineMeta?.windowStart;
  const startMonthName = windowStartInfo
    ? formatWibDate(new Date(Date.UTC(windowStartInfo.year, windowStartInfo.month - 1, 15)), { month: 'short' })
    : '';
  const baselineLabel = windowStartInfo && prevMonthInfo
    ? `Rata-rata (${startMonthName}–${prevMonthName})`
    : 'Rata-rata 6 Bln';

  const overviewLabels = useMemo(
    () => ({
      current: chartLabel || 'Bulan Ini',
      previous: prevMonthLabel,
      baseline: baselineLabel,
    }),
    [chartLabel, prevMonthLabel, baselineLabel]
  );

  const toggleItems: ChartSeriesToggleItem[] = useMemo(() => {
    const isRevenue = metricType === 'revenue';
    return [
      {
        key: 'current',
        label: isRevenue ? 'Nilai Booking' : 'Treatment (Hari Ini)',
        color: 'rgb(var(--c-accent))',
        shape: isRevenue ? 'area' : 'bar',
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
          baselineMeta?.reason === 'INSUFFICIENT_HISTORY'
            ? `Riwayat data belum mencukupi (tersedia ${baselineMeta.monthsUsed} dari minimal 3 bulan)`
            : baselineMeta?.reason === 'NO_HISTORY'
            ? 'Belum ada riwayat transaksi 6 bulan sebelumnya'
            : 'Data baseline tidak tersedia',
      },
      // Pembanding silang pada sumbu-Y kedua (perilaku dual-axis 0829151d)
      isRevenue
        ? { key: 'bookings', label: 'Treatment', color: 'rgb(var(--c-info))', shape: 'area' }
        : { key: 'revenue', label: 'Nilai Booking', color: 'rgb(var(--c-info))', shape: 'line' },
    ];
  }, [metricType, prevMonthLabel, baselineLabel, baselineAvailable, baselineMeta]);

  const fetchStatus = async () => {
    try {
      setError(null);
      const now = new Date();
      const year = now.getFullYear();
      const month = now.getMonth() + 1;
      const todayWib = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

      const [health, resCount, analytics, chatList] = await Promise.all([
        refreshApi<any>('/api/admin/health'),
        refreshApi<any>(`/api/admin/reservations/count?date=${todayWib}&refresh=1`),
        canViewFinancialOverview
          ? refreshApi<any>(`/api/admin/financial-analytics?year=${year}&month=${month}&baselineMonths=${baselinePeriod}`)
          : Promise.resolve(null),
        refreshApi<any>('/api/admin/live-chat/conversations?limit=1'),
      ]);

      setHealthData(health);
      setReservationsToday(pickNumber(resCount?.count));
      setChats(pickNumber(chatList?.total));

      if (canViewFinancialOverview && analytics) {
        const d = analytics?.data;
        setRevenueMonth(pickNumber(d?.kpi?.totalRevenue));
        setAovMonth(pickNumber(d?.kpi?.aov));
        setChartLabel(d?.monthName ? `${d.monthName} ${d.year}` : '');
        setChartData(mapDailyTrendToChart(d?.dailyTrend));
        setBaselineMeta(d?.baseline ?? null);
        setProfiles(mapAnalyticsProfiles(d?.baselineProfiles));
      }
    } catch (err: any) {
      console.error('Failed to load dashboard overview metrics:', err);
      setError('Gagal memuat metrik. Angka tidak ditampilkan agar tidak menyesatkan.');
    } finally {
      setLoading(false);
      emitBootPhase('data');
    }
  };

  useEffect(() => {
    fetchStatus();
    const countInterval = setInterval(async () => {
      try {
        const todayWib = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
        const [health, resCount, chatList] = await Promise.all([
          refreshApi<any>('/api/admin/health'),
          refreshApi<any>(`/api/admin/reservations/count?date=${todayWib}&refresh=1`),
          refreshApi<any>('/api/admin/live-chat/conversations?limit=1'),
        ]);
        setHealthData(health);
        setReservationsToday(pickNumber(resCount?.count));
        setChats(pickNumber(chatList?.total));
      } catch (err) {
        console.warn('Silent overview refresh failed:', err);
      }
    }, 60000);

    const analyticsInterval = canViewFinancialOverview
      ? setInterval(async () => {
          try {
            const now = new Date();
            const year = now.getFullYear();
            const month = now.getMonth() + 1;
            const analytics = await refreshApi<any>(`/api/admin/financial-analytics?year=${year}&month=${month}&baselineMonths=${baselinePeriod}`);
            const d = analytics?.data;
            setRevenueMonth(pickNumber(d?.kpi?.totalRevenue));
            setAovMonth(pickNumber(d?.kpi?.aov));
            setChartLabel(d?.monthName ? `${d.monthName} ${d.year}` : '');
            setChartData(mapDailyTrendToChart(d?.dailyTrend));
            setBaselineMeta(d?.baseline ?? null);
            setProfiles(mapAnalyticsProfiles(d?.baselineProfiles));
          } catch (err) {
            console.warn('Silent analytics refresh failed:', err);
          }
        }, 300000)
      : null;

    return () => {
      clearInterval(countInterval);
      if (analyticsInterval) clearInterval(analyticsInterval);
    };
  }, [canViewFinancialOverview, baselinePeriod]);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <PageHeader
        title="Overview"
        meta={
          <p className="text-xs text-ink-3 mt-0.5 flex items-center gap-1.5 flex-wrap">
            <span>Statistik operasional riil & metrik konektivitas</span>
            <span className="text-divider">·</span>
            <span className="text-[10px] text-ink-2 font-mono bg-surface-2 px-1.5 py-0.5 rounded border border-divider">
              Update: {BUILD_DATE}, {BUILD_TIME}
            </span>
          </p>
        }
        actions={
          <>
            {canViewFinancialOverview && (
              <Link
                to="/admin/financial-analytics"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-accent hover:bg-accent-hover text-accent-ink rounded-xl text-xs font-bold shadow-xs transition duration-150 active:scale-[0.98]"
              >
                <TrendingUp size={14} aria-hidden="true" />
                <span>Dashboard Transaksi & Nilai Booking</span>
              </Link>
            )}
            <Button
              variant="neutral"
              size="sm"
              onClick={() => { setLoading(true); fetchStatus(); }}
              loading={loading}
              icon={<RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden="true" />}
            >
              Refresh Metrics
            </Button>
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-accent-soft text-accent border border-accent/30">
              {APP_VERSION}
            </span>
          </>
        }
      />

      {/* Error Banner */}
      {error && (
        <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-danger-soft border border-danger-line text-xs text-danger">
          <span className="flex items-center gap-2"><AlertTriangle size={14} /> {error}</span>
          <button onClick={() => { setLoading(true); fetchStatus(); }} className="font-bold underline cursor-pointer">Coba lagi</button>
        </div>
      )}

      {/* Stat Cards */}
      <div className={`grid grid-cols-1 md:grid-cols-2 ${canViewFinancialOverview ? 'lg:grid-cols-4' : 'lg:grid-cols-2'} gap-4 sm:gap-5`}>
        <Link to="/admin/live-chat" className="block group">
          <KpiCard
            label="Total Percakapan"
            value={chats !== null ? chats : '-'}
            hint="Seluruh percakapan tercatat"
            icon={<MessageSquare size={18} className="text-accent" />}
            hoverable
          />
        </Link>

        <Link to="/admin/reservations" className="block group">
          <KpiCard
            label="Reservasi Masuk Hari Ini"
            value={reservationsToday !== null ? reservationsToday : '-'}
            hint="Dihitung dari waktu masuk (WIB)"
            icon={<Calendar size={18} className="text-info" />}
            hoverable
            emphasis="primary"
          />
        </Link>

        {canViewFinancialOverview && (
          <>
            <Link to="/admin/financial-analytics" className="block group">
              <KpiCard
                label="Nilai Booking Bulan Ini"
                value={formatRupiah(revenueMonth)}
                hint={chartLabel ? `Bulan ${chartLabel}` : 'Bulan berjalan'}
                icon={<DollarSign size={18} className="text-success" />}
                hoverable
              />
            </Link>

            <KpiCard
              label="Rata-rata Order (AOV)"
              value={formatRupiah(aovMonth)}
              hint="Nilai Booking / reservasi aktif"
              icon={<TrendingUp size={18} className="text-info" />}
            />
          </>
        )}
      </div>

      {/* Sentralisasi Kontrol Analitik Overview */}
      {canViewFinancialOverview && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-surface-1 border border-divider rounded-2xl shadow-xs">
          <div className="flex items-center gap-2 text-xs font-bold text-ink">
            <TrendingUp size={16} className="text-accent shrink-0" />
            <span>Kontrol Analitik Terpusat</span>
            <span className="hidden md:inline text-ink-3 font-normal text-[11px]">
              · Selaras untuk grafik harian, profil kepadatan, dan pertumbuhan
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Switcher Metrik Utama */}
            <MetricTypeSwitch value={metricType} onChange={setMetricType} />

            {/* Switcher Periode Baseline Multi-Bulan */}
            <div className="inline-flex rounded-lg bg-surface-2 p-0.5 border border-divider text-xs font-medium">
              <button
                type="button"
                onClick={() => setBaselinePeriod(3)}
                className={`px-3 py-1 rounded-md transition cursor-pointer ${
                  baselinePeriod === 3
                    ? 'bg-surface-1 text-ink font-bold shadow-xs'
                    : 'text-ink-3 hover:text-ink'
                }`}
              >
                Baseline 3 Bulan
              </button>
              <button
                type="button"
                onClick={() => setBaselinePeriod(6)}
                className={`px-3 py-1 rounded-md transition cursor-pointer ${
                  baselinePeriod === 6
                    ? 'bg-surface-1 text-ink font-bold shadow-xs'
                    : 'text-ink-3 hover:text-ink'
                }`}
              >
                Baseline 6 Bulan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Analytics Chart Block */}
      <div className={`grid grid-cols-1 ${canViewFinancialOverview ? 'lg:grid-cols-3' : 'lg:grid-cols-1'} gap-6`}>
        {/* Main Composed Chart — hanya untuk role dengan izin omzet (KNOWN #358 K-1) */}
        {canViewFinancialOverview && (
        <Card className="lg:col-span-2 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-ink">Kepadatan Treatment & Nilai Booking Harian</h3>
                <Link to="/admin/financial-analytics" className="text-xs font-bold text-accent hover:underline">
                  Detail Transaksi →
                </Link>
              </div>
              <p className="text-xs text-ink-3">
                {chartLabel ? `Profil kepadatan treatment & pembanding per tanggal (${chartLabel})` : 'Profil kepadatan treatment & pembanding per tanggal'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ChartSeriesToggle
                items={toggleItems}
                visible={chartVisible}
                onToggle={toggleChartSeries}
              />
            </div>
          </div>

          <div className="h-72">
            {hasChartData(chartData) || chartData.some((p) => (p.avg6mRevenue ?? 0) > 0 || (p.avg6mBookings ?? 0) > 0) ? (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="rgb(var(--c-accent))" stopOpacity={0.25}/>
                      <stop offset="95%" stopColor="rgb(var(--c-accent))" stopOpacity={0}/>
                    </linearGradient>
                    <linearGradient id="colorBookings" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="rgb(var(--c-accent))" stopOpacity={0.25}/>
                      <stop offset="95%" stopColor="rgb(var(--c-accent))" stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis dataKey="name" stroke="rgb(var(--c-ink-3))" fontSize={11} tickFormatter={(val) => `Tgl ${val}`} />
                  {/* Sumbu kiri: jumlah treatment. Sumbu kanan: nilai booking (Rp) — perilaku dual-axis 0829151d. */}
                  <YAxis yAxisId="left" width={48} stroke="rgb(var(--c-accent))" fontSize={11} allowDecimals={false} />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    width={56}
                    stroke="rgb(var(--c-info))"
                    fontSize={11}
                    tickFormatter={(val) => (val >= 1000000 ? `${(val / 1000000).toFixed(1)}jt` : `${(val / 1000).toFixed(0)}k`)}
                  />
                  <Tooltip
                    content={
                      <DailyComparisonTooltip
                        labels={overviewLabels}
                        baselineAvailable={baselineAvailable}
                        showBookings={true}
                        metricType={metricType}
                      />
                    }
                  />
                  {/* Seri utama mengikuti toggle metrik (desain lokal) */}
                  {metricType === 'revenue' && chartVisible.current && (
                    <Area
                      yAxisId="right"
                      type="monotone"
                      dataKey="revenue"
                      name="Nilai Booking (Rp)"
                      stroke="rgb(var(--c-accent))"
                      strokeWidth={2.5}
                      fillOpacity={1}
                      fill="url(#colorRevenue)"
                    />
                  )}
                  {metricType === 'bookings' && chartVisible.current && (
                    <Bar
                      yAxisId="left"
                      dataKey="bookings"
                      name="Treatment"
                      fill="rgb(var(--c-accent))"
                      radius={[4, 4, 0, 0]}
                    />
                  )}
                  {/* Pembanding silang pada sumbu-Y kedua */}
                  {metricType === 'bookings' && chartVisible.revenue && (
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="revenue"
                      name="Nilai Booking (Rp)"
                      stroke="rgb(var(--c-info))"
                      strokeWidth={2}
                      dot={{ r: 2 }}
                      connectNulls={false}
                    />
                  )}
                  {metricType === 'revenue' && chartVisible.bookings && (
                    <Area
                      yAxisId="left"
                      type="monotone"
                      dataKey="bookings"
                      name="Treatment"
                      stroke="rgb(var(--c-info))"
                      strokeWidth={2}
                      fillOpacity={0.15}
                      fill="url(#colorBookings)"
                    />
                  )}
                  {chartVisible.lastMonth && (
                    <Line
                      yAxisId={metricType === 'revenue' ? 'right' : 'left'}
                      type="monotone"
                      dataKey={dailyKeys.lastMonth}
                      name={prevMonthLabel}
                      stroke="rgb(var(--c-info))"
                      strokeDasharray="4 4"
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                    />
                  )}
                  {chartVisible.baseline && baselineAvailable && (
                    <Line
                      yAxisId={metricType === 'revenue' ? 'right' : 'left'}
                      type="monotone"
                      dataKey={dailyKeys.baseline}
                      name={baselineLabel}
                      stroke="rgb(var(--c-warning))"
                      strokeWidth={2.5}
                      dot={false}
                      connectNulls={false}
                    />
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center gap-2">
                <Activity size={28} className="text-ink-3" />
                <p className="text-sm font-bold text-ink">Belum ada transaksi tercatat bulan ini</p>
                <p className="text-xs text-ink-3">Grafik akan terisi otomatis setelah reservasi pertama pada bulan berjalan.</p>
                <Link to="/admin/financial-analytics" className="text-xs font-bold text-accent">Buka Dashboard Transaksi →</Link>
              </div>
            )}
          </div>

          {/* Catatan Kaki Baseline */}
          <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between text-[11px] text-ink-3 border-t border-divider gap-1">
            <span>
              * Mode{' '}
              {describeBaselineMode(baselineMeta?.mode, baselineMeta?.smoothingWindowDays)}{' '}
              ·{' '}
              {baselineAvailable
                ? `Basis data ${baselineMeta.monthsUsed} dari ${baselineMeta.monthsRequested} bulan historis`
                : 'Baseline dinonaktifkan (riwayat belum mencukupi)'}
            </span>
            <span className="italic">Garis putus-putus & kurva adalah pembanding historis, bukan target.</span>
          </div>
        </Card>
        )}

        {/* BullMQ & Queue System Monitor */}
        <Card className="p-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center space-x-2">
              <Layers size={18} className="text-accent" />
              <h3 className="text-sm font-bold text-ink">Status Antrean System</h3>
            </div>
            <p className="text-xs text-ink-3">
              Pemantauan engine antrean BullMQ dan liveness engine WhatsApp
            </p>

            <div className="space-y-3 mt-4">
              {/* Queue Mode indicator */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-2 border border-divider">
                <div className="flex items-center space-x-3">
                  <Server size={16} className="text-ink-3" />
                  <div>
                    <p className="text-[11px] text-ink-3">Database Queue Mode</p>
                    <p className="text-xs font-bold text-ink">
                      {healthData?.redisQueue === 'BULLMQ_ACTIVE' ? 'BullMQ (Active Redis)' : 'In-Memory Fallback'}
                    </p>
                  </div>
                </div>
                <div className={`h-2.5 w-2.5 rounded-full ${healthData?.redisQueue === 'BULLMQ_ACTIVE' ? 'bg-success shadow-xs' : 'bg-warning shadow-xs'}`}></div>
              </div>

              {/* WAHA Engine Status */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-2 border border-divider">
                <div className="flex items-center space-x-3">
                  <Activity size={16} className="text-ink-3" />
                  <div>
                    <p className="text-[11px] text-ink-3">WhatsApp Engine (WAHA)</p>
                    <p className="text-xs font-bold text-ink">
                      {healthData?.wahaStatus || 'OFFLINE'}
                    </p>
                  </div>
                </div>
                <div className={`h-2.5 w-2.5 rounded-full ${healthData?.wahaStatus === 'WORKING' ? 'bg-success shadow-xs' : healthData?.wahaStatus === 'SCAN_QR_CODE' ? 'bg-warning shadow-xs' : 'bg-danger shadow-xs'}`}></div>
              </div>

              {/* Haversine distance engine */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-2 border border-divider">
                <div className="flex items-center space-x-3">
                  <Server size={16} className="text-ink-3" />
                  <div>
                    <p className="text-[11px] text-ink-3">Location Engine</p>
                    <p className="text-xs font-bold text-ink">
                      Haversine (Fallback Active)
                    </p>
                  </div>
                </div>
                <div className="h-2.5 w-2.5 rounded-full bg-success shadow-xs"></div>
              </div>
            </div>
          </div>

          <div className="pt-3.5 border-t border-divider text-[11px] text-ink-3 flex flex-wrap justify-between items-center gap-2">
            <span>Uptime: {healthData ? `${(healthData.systemUptimeSeconds / 3600).toFixed(2)} hours` : 'loading...'}</span>
            <span className="text-[10px] text-ink-3">
              Status server operasional aktif
            </span>
          </div>
        </Card>
      </div>

      {/* Tren Pertumbuhan Multi-Bulan (Growth 3, 6, 12 Bulan) */}
      {canViewFinancialOverview && (
        <MultiMonthGrowthCard metricType={metricType} initialMonths={6} />
      )}

      {/* Profil Kepadatan Hari & Rata-rata per Tanggal */}
      {canViewFinancialOverview && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          <WeekdayProfileCard profiles={profiles} metricType={metricType} isLoading={loading} />
          <DayOfMonthProfileCard profiles={profiles} metricType={metricType} isLoading={loading} />
        </div>
      )}
    </div>
  );
};
