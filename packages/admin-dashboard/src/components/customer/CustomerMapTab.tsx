import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { RefreshCw, MapPin, AlertTriangle } from 'lucide-react';
import { useUiFeedback } from '../common/UiFeedback';
import {
  fetchCustomerMapPoints,
  MapPoint,
  ClinicMapMeta,
} from '../../services/api';
import { loadLeaflet } from '../../utils/leafletLoader';

// Kontrak error modul peta: seluruh `catch` kosong di berkas ini SENGAJA senyap.
// Semua operasi Leaflet (invalidateSize, removeLayer, flyTo, zoom) bersifat
// kosmetik dan rutin gagal setelah peta/layer dilepas saat tab berpindah atau
// komponen dibongkar. Tidak ada data bisnis yang berubah, jadi menampilkan toast
// justru mengganggu. Kegagalan pemuatan data peta tetap diberi pesan sendiri.
// REVISI-1 Tahap 3.2: hapus fungsi lokal bayangan — satu seam kanonis.
import { getGoogleMapsDirectionUrl } from '../../utils/geoUtils';
import {
  computeSpatialMetrics,
  disperseOverlappingPoints,
  filterPointsByCity,
  filterPointsByStatus,
  markerColor,
  locationVisual,
  normalizeCity,
  SpatialStatus,
  uniqueCities,
} from '../../utils/customerMapUtils';

export interface CustomerMapTabProps {
  onSelectCustomer?: (customerId: string) => void;
}

const DEFAULT_CENTER: [number, number] = [-7.35084, 112.72892];
const DEFAULT_ZOOM = 11;
// Bounding box Surabaya Raya + Gresik (longgar agar panning tidak terasa 'dikunci'):
// Southwest (Porong/Krian/Mojokerto) to Northeast (Gresik Utara/Selat Madura)
const SURABAYA_RAYA_BOUNDS: [[number, number], [number, number]] = [
  [-7.90, 112.10],
  [-6.75, 113.15],
];
// Batas regional maksimal untuk mode 'Semua wilayah': Jawa Timur & sekitarnya (tidak pernah sampai se-Indonesia)
const REGIONAL_MAX_BOUNDS: [[number, number], [number, number]] = [
  [-8.50, 111.00],
  [-6.50, 114.50],
];
const RING_COLORS = ['rgb(var(--c-accent))', 'rgb(var(--c-info))', 'rgb(var(--c-danger))'];

// Basemap Peta Jalan. M17-11: konfigurasi (URL + kunci peta + atribusi) diambil
// RUNTIME dari `GET /api/config/public`, BUKAN dari build-arg Vite. Bundle tidak
// memuat nama provider/kunci sama sekali, sehingga rotasi kunci atau ganti
// provider cukup lewat env server (tanpa rebuild image).
interface BasemapConfig {
  url: string;
  attribution: string;
  maxNativeZoom: number;
  subdomains: string | undefined;
}

// Fallback lokal bila endpoint config tidak tersedia: Esri World Light Gray Base.
// Esri hanya punya tile sampai zoom 16; maxNativeZoom 16 membuat Leaflet melakukan
// stretching di zoom 17-18 tanpa me-request tile 404.
const FALLBACK_BASEMAP: BasemapConfig = {
  url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
  attribution:
    '&copy; Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS User Community',
  maxNativeZoom: 16,
  subdomains: undefined,
};

let publicBasemapPromise: Promise<BasemapConfig> | null = null;

function loadPublicBasemap(): Promise<BasemapConfig> {
  if (!publicBasemapPromise) {
    publicBasemapPromise = fetch('/api/config/public', {
      headers: { Accept: 'application/json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: any) => {
        const map = json?.map;
        // Tolak skema selain https (defense-in-depth terhadap respons cacat).
        if (!map || typeof map.basemapUrl !== 'string' || !/^https:\/\//i.test(map.basemapUrl)) {
          return FALLBACK_BASEMAP;
        }
        return {
          url: map.basemapUrl,
          attribution:
            typeof map.attribution === 'string' && map.attribution
              ? map.attribution
              : FALLBACK_BASEMAP.attribution,
          maxNativeZoom:
            typeof map.maxNativeZoom === 'number' ? map.maxNativeZoom : FALLBACK_BASEMAP.maxNativeZoom,
          subdomains: typeof map.subdomains === 'string' ? map.subdomains : undefined,
        };
      })
      .catch(() => FALLBACK_BASEMAP);
  }
  return publicBasemapPromise;
}

function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const CustomerMapTab: React.FC<CustomerMapTabProps> = ({ onSelectCustomer }) => {
  const { toast } = useUiFeedback();
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const clusterRef = useRef<any>(null);
  const basecampLayerRef = useRef<any>(null);
  const tileLayerRef = useRef<any>(null);
  const boundaryLayerRef = useRef<any>(null);
  const basemapRef = useRef<BasemapConfig>(FALLBACK_BASEMAP);
  const hasInitialFittedRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const onSelectCustomerRef = useRef(onSelectCustomer);
  useEffect(() => {
    onSelectCustomerRef.current = onSelectCustomer;
  }, [onSelectCustomer]);

  const [boundaryGeo, setBoundaryGeo] = useState<any>(null);
  const [geoLoading, setGeoLoading] = useState<boolean>(false);

  const [points, setPoints] = useState<MapPoint[]>([]);
  const [clinic, setClinic] = useState<ClinicMapMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kotaFilter, setKotaFilter] = useState<string>('');
  const [showAllCities, setShowAllCities] = useState(false);
  const [showRadius, setShowRadius] = useState(true);
  const [mapMode, setMapMode] = useState<'streets' | 'area'>('streets');
  const [leafletFailed, setLeafletFailed] = useState(false);
  // Tombol "Coba Lagi" memicu ulang effect inisialisasi peta (KNOWN #344).
  const [leafletRetryKey, setLeafletRetryKey] = useState(0);
  const [hiddenStatuses, setHiddenStatuses] = useState<Set<SpatialStatus>>(new Set());
  const [onlyStaffFilter, setOnlyStaffFilter] = useState(false);

  const toggleStatus = (status: SpatialStatus) => {
    setHiddenStatuses((prev) => {
      const next = new Set(prev);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  };

  const [mapReady, setMapReady] = useState(false);
  const [currentZoom, setCurrentZoom] = useState(DEFAULT_ZOOM);

  const kotaOptions = useMemo(() => uniqueCities(points), [points]);
  const cityFiltered = useMemo(
    () => filterPointsByCity(points, kotaFilter),
    [points, kotaFilter]
  );
  const allowedStatuses = useMemo(
    () =>
      new Set<SpatialStatus>(
        (['reserved', 'mql', 'out_of_coverage'] as SpatialStatus[]).filter(
          (s) => !hiddenStatuses.has(s)
        )
      ),
    [hiddenStatuses]
  );
  const visiblePoints = useMemo(() => {
    let pts = filterPointsByStatus(cityFiltered, allowedStatuses);
    if (onlyStaffFilter) {
      pts = pts.filter((p) => p.location_source === 'manual_staff');
    }
    return pts;
  }, [cityFiltered, allowedStatuses, onlyStaffFilter]);
  const metrics = useMemo(
    () => computeSpatialMetrics(visiblePoints),
    [visiblePoints]
  );

  const loadPoints = useCallback(
    async (allCities: boolean, fresh = false) => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const ac = new AbortController();
      abortControllerRef.current = ac;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchCustomerMapPoints(
          undefined,
          allCities ? 'all' : undefined,
          { fresh }
        );
        if (ac.signal.aborted) return;
        setPoints(res.points || []);
        setClinic(res.clinic || null);
        if (fresh) {
          hasInitialFittedRef.current = false;
        }
      } catch (err: any) {
        if (ac.signal.aborted) return;
        const msg = err?.message || 'Gagal memuat titik sebaran pelanggan.';
        setError(msg);
        toast(msg, 'error');
      } finally {
        if (!ac.signal.aborted) setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    loadPoints(showAllCities);
  }, [showAllCities, loadPoints]);

  useEffect(() => {
    let disposed = false;
    let createdMap: any = null;

    const initMap = async () => {
      setLeafletFailed(false);
      try {
        await loadLeaflet();
      } catch (err) {
        console.error('[CustomerMapTab] Gagal memuat library Leaflet vendor lokal:', err);
        if (!disposed) setLeafletFailed(true);
        return;
      }

      // Konfigurasi basemap diambil runtime (kunci/provider tidak ditanam di bundle).
      const basemap = await loadPublicBasemap();
      basemapRef.current = basemap;

      if (mapContainerRef.current) {
        if ((mapContainerRef.current as any)._leaflet_id) {
          delete (mapContainerRef.current as any)._leaflet_id;
        }
      }

      if (disposed || !mapContainerRef.current || mapRef.current) return;

      const L = (window as any).L;
      if (!L) {
        console.error('[CustomerMapTab] window.L tidak ditemukan setelah loadLeaflet');
        if (!disposed) setLeafletFailed(true);
        return;
      }

      const map = L.map(mapContainerRef.current, {
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        minZoom: 8,
        maxZoom: 18,
        maxBounds: REGIONAL_MAX_BOUNDS,
        maxBoundsViscosity: 1.0,
        zoomControl: false,
        attributionControl: false,
        scrollWheelZoom: true,
      });
      map.on('zoomend', () => {
        try { setCurrentZoom(map.getZoom()); } catch { /* safe-catch-ok: Leaflet zoom saat unmount */ }
      });
      setCurrentZoom(map.getZoom());

      if (!map.getPane('boundaryPane')) {
        const bp = map.createPane('boundaryPane');
        bp.style.zIndex = '250';
      }

      if (!map.getPane('radiusPane')) {
        const rp = map.createPane('radiusPane');
        rp.style.zIndex = '280';
      }

      // Basemap Peta Jalan (CARTO light_nolabels + grayscale, atau fallback Esri) — sangat simple, hanya jalan
      const tileLayer = L.tileLayer(basemap.url, {
        minZoom: 4,
        maxZoom: 18,
        maxNativeZoom: basemap.maxNativeZoom,
        attribution: basemap.attribution,
        subdomains: basemap.subdomains as any,
        className: 'customer-map-osm-gray',
      });
      tileLayer.addTo(map);
      tileLayerRef.current = tileLayer;

      // FeatureGroup standar Leaflet (mendukung getBounds dan circleMarker presisi)
      const markersLayer = L.featureGroup();
      map.addLayer(markersLayer);

      createdMap = map;
      mapRef.current = map;
      clusterRef.current = markersLayer;

      // Invalidate size setelah DOM siap (mencegah koordinat NaN)
      setTimeout(() => {
        if (!disposed && map) {
          try {
            map.invalidateSize();
          } catch {
            // safe-catch-ok: Leaflet invalidateSize after async mount may hit destroyed container
          }
        }
      }, 150);

      if (!disposed) setMapReady(true);
    };

    initMap();

    return () => {
      disposed = true;
      const toRemove = createdMap || mapRef.current;
      if (toRemove) {
        try {
          toRemove.remove();
        } catch {
          // safe-catch-ok: Leaflet map cleanup during unmount when DOM node already detached
        }
      }
      if (mapRef.current === toRemove) {
        mapRef.current = null;
        clusterRef.current = null;
        tileLayerRef.current = null;
        boundaryLayerRef.current = null;
        basecampLayerRef.current = null;
      }
      if (mapContainerRef.current) {
        delete (mapContainerRef.current as any)._leaflet_id;
      }
    };
  }, [leafletRetryKey]);

  // Responsivitas kontainer: invalidateSize saat tab/resize berubah (cegah ubin abu-abu)
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || !mapReady) return;
    const ro = new ResizeObserver(() => {
      if (mapRef.current) {
        try {
          mapRef.current.invalidateSize();
        } catch { /* safe-catch-ok: Leaflet resize saat container unmount */ }
      }
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
    };
  }, [mapReady]);

  // Preload GeoJSON boundary sekali saat peta siap (mode bebas), mencegah blank flash saat toggle Area Vektor
  useEffect(() => {
    if (!mapReady) return;
    let cancelled = false;
    const loadGeo = async () => {
      setGeoLoading(true);
      try {
        let res = await fetch('/admin/geo/surabaya-sidoarjo.geojson');
        if (!res.ok) {
          res = await fetch('/geo/surabaya-sidoarjo.geojson');
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const geoData = await res.json();
        if (!cancelled) setBoundaryGeo(geoData);
      } catch (e) {
        console.error('Gagal memuat boundary geojson:', e);
      } finally {
        if (!cancelled) setGeoLoading(false);
      }
    };
    loadGeo();
    return () => {
      cancelled = true;
    };
  }, [mapReady]);

  // Mode Tampilan Peta: Peta Jalan (CartoDB) vs Area Vektor (Batas Sby & Sda Murni)
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    const L = (window as any).L;
    if (!L) return;

    if (mapMode === 'streets') {
      if (boundaryLayerRef.current && map.hasLayer(boundaryLayerRef.current)) {
        try {
          map.removeLayer(boundaryLayerRef.current);
        } catch {
          // safe-catch-ok: Leaflet boundary layer may already be removed on map teardown
        }
      }
      if (!tileLayerRef.current) {
        const basemap = basemapRef.current;
        tileLayerRef.current = L.tileLayer(basemap.url, {
          minZoom: 4,
          maxZoom: 18,
          maxNativeZoom: basemap.maxNativeZoom,
          attribution: basemap.attribution,
          subdomains: basemap.subdomains as any,
          className: 'customer-map-osm-gray',
        });
      }
      if (tileLayerRef.current) {
        tileLayerRef.current.setOpacity(1);
      }
      if (tileLayerRef.current && !map.hasLayer(tileLayerRef.current)) {
        tileLayerRef.current.addTo(map);
      }
    } else {
      // Area Vektor Mode (Batas wilayah bergradasi: Hijau Kota, Orange Kecamatan, Biru pudar Kelurahan)
      // Redam tile jalan menjadi 0 tanpa membuang cache DOM-nya (zero-flash)
      if (tileLayerRef.current) {
        tileLayerRef.current.setOpacity(0);
      }

      if (!boundaryLayerRef.current) {
        if (!boundaryGeo) return; // Menunggu data tiba secara reaktif
        const bLayer = L.geoJSON(boundaryGeo, {
          pane: 'boundaryPane',
          style: (feature: any) => {
            const level = feature?.properties?.level;
            if (level === 'regency_border') {
              // Kota / Kabupaten: Hijau tebal tegas
              return {
                color: 'rgb(var(--c-accent))',
                weight: 3.2,
                opacity: 0.95,
                fill: false,
                interactive: false,
                className: 'pointer-events-none',
              };
            }
            if (level === 'district_border') {
              // Kecamatan: Orange sedang
              return {
                color: 'rgb(var(--c-caution))',
                weight: 1.8,
                opacity: 0.85,
                fill: false,
                interactive: false,
                className: 'pointer-events-none',
              };
            }
            // Kelurahan / Desa: poligon biru pudar lembut (hierarki warna: hijau → orange → biru pudar)
            return {
              fillColor: 'rgb(var(--c-info-soft))',
              fillOpacity: 0.65,
              color: 'rgb(var(--c-info-line))',
              weight: 0.8,
              opacity: 0.9,
              dashArray: '2, 3',
              interactive: true,
            };
          },
          onEachFeature: (feature: any, layer: any) => {
            const p = feature?.properties;
            // Border garis (regency/district): pointer-events-none via className (style callback),
            // tidak pernah menangkap pointer di atas tooltip poligon kelurahan.
            if (p && p.level !== 'village') {
              return;
            }
            if (p && p.level === 'village') {
              layer.bindTooltip(
                `<div style="font-family:inherit;font-size:11px;line-height:1.4">` +
                  `<b style="color:rgb(var(--c-info))">${escapeHtml(p.village || 'Kelurahan')}</b><br/>` +
                  `<span style="color:rgb(var(--c-ink-2))">Kec. ${escapeHtml(p.district || '')} · ${escapeHtml(p.regency || '')}</span>` +
                `</div>`,
                { sticky: false, direction: 'auto', opacity: 0.95 }
              );
              layer.on({
                mouseover: (e: any) => {
                  e.target.setStyle({
                    fillColor: 'rgb(var(--c-info-soft))',
                    fillOpacity: 0.85,
                    color: 'rgb(var(--c-info))',
                    weight: 1.5,
                    opacity: 1,
                    dashArray: undefined,
                  });
                },
                mouseout: () => {
                  bLayer.resetStyle(layer);
                },
              });
            }
          },
        });
        boundaryLayerRef.current = bLayer;
      }
      if (boundaryLayerRef.current && !map.hasLayer(boundaryLayerRef.current)) {
        boundaryLayerRef.current.addTo(map);
      }
    }
    // Leaflet mempertahankan viewport secara native via setOpacity — tidak perlu force setView.
  }, [mapReady, mapMode, boundaryGeo]);

  // Adaptive camera bounds: "Semua wilayah" membebaskan zoom-out (pelanggan luar kota), default terkunci Sby Raya
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    try {
      if (showAllCities) {
        // Zoom 8 memperlihatkan gambaran makro Jawa Timur
        map.setMinZoom(8);
        map.setMaxBounds(REGIONAL_MAX_BOUNDS);
      } else {
        // Zoom 8 mengunci fokus lapang Surabaya Raya & Gresik (UX web)
        map.setMinZoom(8);
        map.setMaxBounds(SURABAYA_RAYA_BOUNDS);
      }
    } catch {
      // safe-catch-ok: Leaflet map bounds update before container ready
    }
  }, [mapReady, showAllCities]);

  // Render Titik Pelanggan
  useEffect(() => {
    const map = mapRef.current;
    const cluster = clusterRef.current;
    if (!mapReady || !map || !cluster) return;

    const L = (window as any).L;
    cluster.clearLayers();

    const dispersedPoints = disperseOverlappingPoints(visiblePoints);
    dispersedPoints.forEach((p) => {
      const loc = locationVisual(p);
      const isManualStaff = loc.source === 'manual_staff';
      const fillColor = isManualStaff ? 'rgb(var(--c-d3))' : markerColor(p);
      const strokeColor = isManualStaff ? 'rgb(var(--c-surface))' : loc.borderColor;
      const strokeWidth = 2;
      const radius = loc.radius;
      const marker = L.circleMarker([p.renderLat, p.renderLng], {
        radius,
        color: strokeColor,
        weight: strokeWidth,
        dashArray: loc.dashArray,
        fillColor,
        fillOpacity: loc.fillOpacity,
      });
      const name = escapeHtml((p.name || 'Pelanggan').trim());
      const area = escapeHtml(
        [p.kecamatan, normalizeCity(p.kota)].filter(Boolean).join(', ') || '-'
      );
      const phone = escapeHtml(p.phone || '');

      const statusLabel = p.is_out_of_coverage
        ? 'Di luar jangkauan'
        : p.has_reservation
          ? 'Sudah Reservasi'
          : 'MQL';
      const accuracy = loc.label;
      const distanceText =
        typeof p.distance_km === 'number'
          ? `<div style="color:rgb(var(--c-ink-2))">Jarak: ${p.distance_km} km dari Basecamp</div>`
          : '';
      const staffBadge = isManualStaff
        ? `<div style="display:inline-block;margin-top:4px;padding:2px 8px;border-radius:6px;background:rgb(var(--c-accent-soft));color:rgb(var(--c-accent));font-weight:700">Diedit Bidan/Staf</div>`
        : '';

      const detailBtn =
        onSelectCustomer && p.id
          ? `<button type="button" data-customer-id="${escapeHtml(p.id)}"
               style="display:block;width:100%;margin-top:8px;padding:6px;border:none;border-radius:8px;
                      background:rgb(var(--c-accent));color:rgb(var(--c-accent-ink));font-weight:600;font-size:11px;cursor:pointer">
               Lihat Detail Pelanggan
             </button>`
          : '';
      marker.bindPopup(
        `<div style="font-family:inherit;font-size:12px;line-height:1.5;min-width:180px">
          <div style="font-weight:700;color:rgb(var(--c-ink));margin-bottom:2px">${name}</div>
          <div style="color:rgb(var(--c-ink-2))">${area}</div>
          <div style="color:rgb(var(--c-ink-2))">${phone}</div>
          <div style="display:inline-block;margin-top:4px;padding:1px 6px;border-radius:6px;background:rgb(var(--c-fill-1));color:${fillColor};font-weight:600">${statusLabel}</div>
          ${staffBadge}
          <div style="color:rgb(var(--c-ink-2));margin-top:2px">${accuracy}</div>
          ${distanceText}
          <a href="${getGoogleMapsDirectionUrl(p.lat, p.lng)}" target="_blank" rel="noopener noreferrer"
             style="display:inline-block;margin-top:6px;color:rgb(var(--c-accent));font-weight:600">Navigasi &rarr;</a>
          ${detailBtn}
        </div>`
      );
      cluster.addLayer(marker);
    });

    // ONLY auto-fit bounds on initial mount or when city filter/refresh is explicitly triggered.
    // Switching mapMode ('streets' <-> 'area') or status pills MUST NOT reset zoom/pan!
    if (!hasInitialFittedRef.current) {
      if (visiblePoints.length > 0) {
        try {
          map.invalidateSize();
          const bounds = cluster.getBounds();
          if (bounds && typeof bounds.isValid === 'function' && bounds.isValid()) {
            if (
              clinic &&
              typeof clinic.lat === 'number' &&
              typeof clinic.lng === 'number' &&
              (!kotaFilter || normalizeCity(kotaFilter).toLowerCase() === 'sidoarjo')
            ) {
              bounds.extend([clinic.lat, clinic.lng]);
            }
            map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
            hasInitialFittedRef.current = true;
          } else {
            map.setView([clinic?.lat ?? DEFAULT_CENTER[0], clinic?.lng ?? DEFAULT_CENTER[1]], DEFAULT_ZOOM);
            hasInitialFittedRef.current = true;
          }
        } catch {
          map.setView([clinic?.lat ?? DEFAULT_CENTER[0], clinic?.lng ?? DEFAULT_CENTER[1]], DEFAULT_ZOOM);
          hasInitialFittedRef.current = true;
        }
      } else if (clinic) {
        map.setView([clinic.lat, clinic.lng], DEFAULT_ZOOM);
        hasInitialFittedRef.current = true;
      }
    }
  }, [mapReady, visiblePoints, onSelectCustomer, clinic, kotaFilter]);

  // Basecamp klinik + lingkaran radius jangkauan
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map || !clinic) return;

    const L = (window as any).L;
    if (basecampLayerRef.current) {
      try {
        map.removeLayer(basecampLayerRef.current);
      } catch {
        // safe-catch-ok: Leaflet basecamp layer already detached
      }
      basecampLayerRef.current = null;
    }

    const group = L.layerGroup();
    const rings: number[] = Array.isArray(clinic.rings) && clinic.rings.length > 0
      ? clinic.rings
      : [5, 15, clinic.maxCoverageKm];

    rings.forEach((km, i) => {
      L.circle([clinic.lat, clinic.lng], {
        pane: 'radiusPane',
        radius: km * 1000,
        color: RING_COLORS[i % RING_COLORS.length],
        weight: 1.5,
        fillColor: RING_COLORS[i % RING_COLORS.length],
        fillOpacity: showRadius ? 0.05 : 0,
        opacity: showRadius ? 0.7 : 0,
        interactive: false,
      }).addTo(group);
    });

    const basecamp = L.circleMarker([clinic.lat, clinic.lng], {
      radius: 9,
      color: 'rgb(var(--c-surface))',
      weight: 2.5,
      fillColor: 'rgb(var(--c-danger))',
      fillOpacity: 1,
    });
    basecamp.bindPopup(
      `<div style="font-family:inherit;font-size:12px;line-height:1.5;min-width:160px">
        <div style="font-weight:700;color:rgb(var(--c-ink))">${escapeHtml(clinic.name)}</div>
        <div style="color:rgb(var(--c-ink-2))">Basecamp Klinik</div>
        <div style="color:rgb(var(--c-ink-2))">Jangkauan maks ${clinic.maxCoverageKm} km</div>
        <a href="${getGoogleMapsDirectionUrl(clinic.lat, clinic.lng)}" target="_blank" rel="noopener noreferrer"
           style="display:inline-block;margin-top:6px;color:rgb(var(--c-accent));font-weight:600">Navigasi &rarr;</a>
      </div>`
    );
    basecamp.addTo(group);
    if (typeof basecamp.bindTooltip === 'function') {
      basecamp.bindTooltip(escapeHtml(clinic.name), {
        permanent: false,
        direction: 'top',
        offset: [0, -10],
      });
    }

    group.addTo(map);
    basecampLayerRef.current = group;
  }, [mapReady, clinic, showRadius]);

  // Delegasi klik tombol detail di dalam popup
  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    const container = map.getContainer?.() as HTMLElement | undefined;
    if (!container) return;
    const handlePopupClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement)?.closest?.('[data-customer-id]') as HTMLElement | null;
      const id = target?.getAttribute('data-customer-id');
      if (id) {
        onSelectCustomerRef.current?.(id);
        try {
          map.closePopup();
        } catch {
          // safe-catch-ok: Leaflet popup already closed
        }
      }
    };
    container.addEventListener('click', handlePopupClick);
    return () => container.removeEventListener('click', handlePopupClick);
  }, [mapReady]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl font-bold text-ink tracking-tight flex items-center space-x-2">
            <MapPin className="text-accent" size={22} />
            <span>Sebaran Pelanggan</span>
          </h1>
          <p className="text-xs text-ink-2 mt-0.5">
            Peta sebaran pelanggan interaktif dengan pilihan Peta Jalan dan Area Vektor (Surabaya & Sidoarjo). Klik titik lalu tekan "Lihat Detail Pelanggan".
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Switcher Mode Peta */}
          <div className="inline-flex rounded-xl bg-surface border border-divider p-0.5 shadow-xs text-xs font-semibold">
            <button
              type="button"
              onClick={() => setMapMode('streets')}
              className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                mapMode === 'streets' ? 'bg-accent text-on-solid shadow-xs' : 'text-ink-2 hover:text-ink'
              }`}
              title="Tampilkan peta jalan CartoDB"
            >
              Peta Jalan
            </button>
            <button
              type="button"
              onClick={() => setMapMode('area')}
              className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                mapMode === 'area' ? 'bg-accent text-on-solid shadow-xs' : 'text-ink-2 hover:text-ink'
              }`}
              title="Tampilkan siluet area batas wilayah Surabaya & Sidoarjo tanpa jalan"
            >
              Area Vektor
            </button>
          </div>

          <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface border border-divider text-ink-2 text-xs font-semibold shadow-xs cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showRadius}
              onChange={(e) => setShowRadius(e.target.checked)}
              className="accent-accent"
            />
            <span>Tampilkan Radius</span>
          </label>
          <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface border border-divider text-ink-2 text-xs font-semibold shadow-xs cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showAllCities}
              onChange={(e) => {
                hasInitialFittedRef.current = false;
                setShowAllCities(e.target.checked);
              }}
              className="accent-accent"
            />
            <span>Semua wilayah</span>
          </label>
          <select
            value={kotaFilter}
            onChange={(e) => {
              hasInitialFittedRef.current = false;
              setKotaFilter(e.target.value);
            }}
            className="px-3 py-1.5 rounded-xl bg-surface border border-divider text-ink text-xs font-semibold shadow-xs focus:outline-none focus:border-accent"
          >
            <option value="">Semua Kota</option>
            {kotaOptions.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              hasInitialFittedRef.current = false;
              loadPoints(showAllCities, true);
            }}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl bg-surface border border-divider text-ink-2 hover:bg-fill-1 hover:text-ink transition shadow-xs disabled:opacity-50 flex items-center space-x-1.5 text-xs font-semibold cursor-pointer"
            title="Refresh titik peta"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-accent' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Ringkasan KPI Spasial */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-surface p-3.5 rounded-xl border border-divider shadow-xs">
          <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Total Terpetakan</span>
          <p className="text-lg font-bold text-ink mt-1">{metrics.totalPoints} titik</p>
          <span className="text-[10px] text-ink-2">{metrics.preciseCount} presisi · {metrics.estimatedCount} estimasi</span>
        </div>
        <div className="bg-surface p-3.5 rounded-xl border border-divider shadow-xs">
          <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Keterjangkauan</span>
          <p className="text-lg font-bold text-accent mt-1">{metrics.inCoveragePercent}%</p>
          <span className="text-[10px] text-ink-2">{metrics.inCoverageCount} dalam · {metrics.outOfCoverageCount} luar</span>
        </div>
        <div className="bg-surface p-3.5 rounded-xl border border-divider shadow-xs">
          <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Rata-rata Jarak</span>
          <p className="text-lg font-bold text-ink mt-1">
            {metrics.averageDistanceKm != null ? `${metrics.averageDistanceKm} km` : '-'}
          </p>
          <span className="text-[10px] text-ink-2">dari basecamp</span>
        </div>
        <div className="bg-surface p-3.5 rounded-xl border border-divider shadow-xs">
          <span className="text-[11px] font-bold text-ink-2 uppercase tracking-wider">Top Wilayah</span>
          {metrics.topKecamatan.length > 0 ? (
            <p className="text-[11px] font-semibold text-ink mt-1 leading-snug">
              {metrics.topKecamatan.map((k, i) => `${i + 1}. ${k.name} (${k.count})`).join(' · ')}
            </p>
          ) : (
            <p className="text-lg font-bold text-ink mt-1">-</p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-2">
        {([
          { key: 'reserved' as SpatialStatus, label: 'Sudah Reservasi', color: 'rgb(var(--c-accent))' },
          { key: 'mql' as SpatialStatus, label: 'MQL (Tertarik)', color: 'rgb(var(--c-info))' },
          { key: 'out_of_coverage' as SpatialStatus, label: 'Di luar jangkauan', color: 'rgb(var(--c-ink-3))' },
        ]).map((item) => {
          const hidden = hiddenStatuses.has(item.key);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => toggleStatus(item.key)}
              className={`inline-chip no-touch-min flex items-center gap-1.5 px-2.5 py-1 rounded-full border transition cursor-pointer font-semibold ${
                hidden ? 'opacity-40 line-through bg-fill-1 border-divider' : 'bg-surface border-divider'
              }`}
              title={hidden ? `Tampilkan ${item.label}` : `Sembunyikan ${item.label}`}
            >
              <span className="w-2.5 h-2.5 rounded-full" style={{ background: item.color, display: 'inline-block' }} />
              {item.label}
            </button>
          );
        })}
        <span className="flex items-center gap-1.5 px-2.5 py-1">
          <span
            className="w-2.5 h-2.5 rounded-full"
            style={{ border: '2px solid rgb(var(--c-surface))', background: 'rgb(var(--c-accent))', boxShadow: '0 0 0 1px rgb(var(--c-divider))', display: 'inline-block' }}
          />
          GPS Akurat
        </span>
        <span className="flex items-center gap-1.5 px-2.5 py-1">
          <span
            className="w-2.5 h-2.5 rounded-full"
            style={{ border: '2px dashed rgb(var(--c-ink-2))', display: 'inline-block' }}
          />
          Estimasi Wilayah
        </span>
        <button
          type="button"
          onClick={() => setOnlyStaffFilter((prev) => !prev)}
          className={`inline-chip no-touch-min flex items-center gap-1.5 px-2.5 py-1 rounded-full border transition cursor-pointer font-semibold ${
            onlyStaffFilter ? 'bg-accent-soft text-accent border-accent' : 'bg-surface border-divider text-ink-2'
          }`}
          title={onlyStaffFilter ? 'Tampilkan semua titik' : 'Hanya titik diedit staf'}
        >
          <span
            className="w-2.5 h-2.5 rounded-full"
            style={{ background: 'rgb(var(--c-d3))', border: '1px solid rgb(var(--c-surface))', display: 'inline-block' }}
          />
          {onlyStaffFilter ? 'Menampilkan Hanya Diedit Staf' : 'Diedit Bidan/Staf'}
        </button>
        {clinic && (
          <span className="flex items-center gap-1.5 px-2.5 py-1">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: 'rgb(var(--c-danger))', display: 'inline-block' }} />
            Basecamp
          </span>
        )}
        {mapMode === 'area' && (
          <div className="flex items-center gap-2.5 px-2.5 py-1 bg-surface-2 border border-divider rounded-full text-[11px] font-medium text-ink-2">
            <span className="font-bold text-ink">Batas:</span>
            <span className="flex items-center gap-1">
              <span className="w-3 h-1 rounded-xs bg-accent inline-block" />
              Kota (Hijau)
            </span>
            <span className="flex items-center gap-1">
              <span className="w-3 h-0.5 rounded-xs bg-caution inline-block" />
              Kecamatan (Orange)
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-xs bg-info-soft border border-info-line inline-block" />
              Kelurahan (Biru pudar)
            </span>
          </div>
        )}
        <span className="ml-auto font-semibold">{visiblePoints.length} titik tampil</span>
      </div>

      {leafletFailed ? (
        <div className="bg-surface border border-divider rounded-2xl p-8 text-center">
          <AlertTriangle className="mx-auto text-warning mb-2" size={28} />
          <p className="text-sm font-semibold text-ink">Peta gagal dimuat</p>
          <p className="text-xs text-ink-2 mt-1">
            Pustaka peta lokal tidak dapat dimuat. Klik “Coba Lagi”; bila tetap gagal, muat ulang halaman.
          </p>
          <button
            type="button"
            onClick={() => {
              setLeafletFailed(false);
              setLeafletRetryKey((k) => k + 1);
            }}
            className="mt-3 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-accent hover:bg-accent-hover text-on-solid text-xs font-bold cursor-pointer active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <RefreshCw size={13} />
            <span>Coba Lagi</span>
          </button>
        </div>
      ) : (
        <div className="bg-surface border border-divider rounded-2xl overflow-hidden shadow-xs relative">
          <div
            ref={mapContainerRef}
            className="w-full h-full relative"
            style={{
              height: '580px',
              width: '100%',
              minHeight: '580px',
              background: mapMode === 'area' ? 'rgb(var(--c-app))' : 'rgb(var(--c-fill-1))',
            }}
          />
          {/* Floating Quick Controls */}
          <div className="absolute bottom-3 right-3 z-[400] flex flex-col items-end gap-1.5">
            <div className="flex flex-col bg-surface rounded-xl shadow-md border border-divider overflow-hidden">
              <button
                type="button"
                onClick={() => {
                  const m = mapRef.current;
                  if (!m || !clinic) return;
                  try { m.flyTo([clinic.lat, clinic.lng], 13, { duration: 0.6 }); } catch { /* safe-catch-ok: Leaflet flyTo interrupted during unmount */ }
                }}
                className="px-2.5 py-1.5 text-[11px] font-semibold text-ink hover:bg-fill-1 border-b border-divider flex items-center gap-1.5"
                title="Fokus ke Basecamp Klinik"
              >
                Fokus Basecamp
              </button>
              <button
                type="button"
                onClick={() => {
                  const m = mapRef.current; const c = clusterRef.current;
                  if (!m || !c) return;
                  try {
                    const b = c.getBounds();
                    if (b && b.isValid && b.isValid()) m.fitBounds(b, { padding: [40, 40], maxZoom: 14 });
                  } catch {
                    // safe-catch-ok: Leaflet fitBounds with empty or unmounted layer
                  }
                }}
                className="px-2.5 py-1.5 text-[11px] font-semibold text-ink hover:bg-fill-1 flex items-center gap-1.5"
                title="Pas-kan semua titik terlihat"
              >
                Pas-kan Semua
              </button>
            </div>
            <div className="flex bg-surface rounded-xl shadow-md border border-divider overflow-hidden">
              <button
                type="button"
                onClick={() => { try { mapRef.current?.zoomIn(); } catch { /* safe-catch-ok: Leaflet zoomIn during transition */ } }}
                className="px-3 py-1.5 text-sm font-bold text-ink hover:bg-fill-1 border-r border-divider"
                title="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => { try { mapRef.current?.zoomOut(); } catch { /* safe-catch-ok: Leaflet zoomOut during transition */ } }}
                className="px-3 py-1.5 text-sm font-bold text-ink hover:bg-fill-1"
                title="Zoom out"
              >
                −
              </button>
            </div>
            <div className="px-2 py-1 bg-surface/95 rounded-full text-[10px] font-semibold text-ink-2 border border-divider shadow-sm">
              Zoom {currentZoom}x
            </div>
          </div>
          {loading && (
            <div className="absolute inset-0 bg-white/60 dark:bg-black/60 flex items-center justify-center z-[1001]">
              <RefreshCw className="animate-spin text-accent" size={24} />
            </div>
          )}
          {!loading && mapMode === 'area' && geoLoading && (
            <div className="absolute inset-0 bg-white/40 dark:bg-black/40 flex items-center justify-center z-10 pointer-events-none">
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface shadow-sm border border-divider">
                <RefreshCw className="animate-spin text-accent" size={14} />
                <span className="text-xs font-semibold text-ink-2">Memuat batas wilayah…</span>
              </div>
            </div>
          )}
          {!loading && visiblePoints.length === 0 && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none z-10">
              <MapPin className="text-ink-3 mb-2" size={28} />
              <p className="text-sm font-semibold text-ink">Tidak ada titik untuk ditampilkan</p>
              <p className="text-xs text-ink-2 mt-1">
                {kotaFilter
                  ? 'Coba pilih kota lain atau reset filter.'
                  : 'Titik muncul setelah pelanggan membagikan lokasi atau admin mengisi koordinat.'}
              </p>
            </div>
          )}
          {error && !loading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center z-10">
              <AlertTriangle className="text-danger mb-2" size={28} />
              <p className="text-sm font-semibold text-ink">{error}</p>
              <button
                onClick={() => loadPoints(showAllCities, true)}
                className="mt-3 px-3 py-1.5 rounded-xl bg-accent text-on-solid text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw size={13} /> Coba lagi
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CustomerMapTab;
