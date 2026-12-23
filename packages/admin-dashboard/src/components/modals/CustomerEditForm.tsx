import React, { useState, useEffect, useRef } from 'react';
import { useUiFeedback } from '../common/UiFeedback';
import { Modal } from '../ui/Modal';
import { 
  X, 
  Save, 
  Loader, 
  User, 
  Phone, 
  Home, 
  Crosshair, 
  Search, 
  Link2, 
  CheckCircle2, 
  ChevronDown, 
  ChevronUp, 
  Baby,
  Plus,
  Trash2
} from 'lucide-react';
import { getCurrentDeviceLocation, formatCoord } from '../../utils/geoUtils';
import { useMapsShortlinkResolver } from '../../hooks/useMapsShortlinkResolver';
import { apiRequest } from '../../services/api';
import { RefreshCw } from 'lucide-react';
import { FIELD_INPUT_SURFACE } from '../ui/Fields';

export interface EditableChildItem {
  id?: string;
  name: string;
  ageText: string;
  birthDate?: string | null;
  // [ISU-1/D2] true hanya bila user benar-benar mengubah input tanggal lahir baris ini.
  // Anak existing yang tidak disentuh tanggalnya mengirim payload TANPA key `birthDate`
  // sehingga server mempertahankan `birth_date` lama (bukan mengosongkannya).
  birthDateTouched?: boolean;
}

interface CustomerEditFormProps {
  customer: {
    id: string;
    name: string | null;
    phone: string;
    address?: string | null;
    kelurahan: string | null;
    kecamatan: string | null;
    kota: string | null;
    zipcode: string | null;
    landmark: string | null;
    lat: number | null;
    lng: number | null;
    children?: Array<{
      id?: string;
      name: string;
      raw_age_text?: string | null;
      ageText?: string | null;
      birth_date?: string | null;
      birthDate?: string | null;
    }>;
    preferences?: any;
  };
  onSave: (data: any) => Promise<void>;
  onCancel: () => void;
  loading?: boolean;
  resetKey?: string | number;
}

export const CustomerEditForm: React.FC<CustomerEditFormProps> = ({
  customer,
  onSave,
  onCancel,
  loading = false,
  resetKey,
}) => {
  const { toast, confirm } = useUiFeedback();
  const [saving, setSaving] = useState(false);

  const [formData, setFormData] = useState({
    name: customer.name || '',
    phone: customer.phone || '',
    address: customer.address || customer.preferences?.address || customer.preferences?.full_address || '',
    kelurahan: customer.kelurahan || '',
    kecamatan: customer.kecamatan || '',
    kota: customer.kota || '',
    zipcode: customer.zipcode || '',
    landmark: customer.landmark || customer.preferences?.landmark || customer.preferences?.address_notes || '',
    lat: customer.lat !== null && customer.lat !== undefined ? String(customer.lat) : '',
    lng: customer.lng !== null && customer.lng !== undefined ? String(customer.lng) : '',
  });

  const [children, setChildren] = useState<EditableChildItem[]>(() => {
    const rawList = customer.children || customer.preferences?.children || [];
    if (Array.isArray(rawList) && rawList.length > 0) {
      return rawList.map((c: any) => ({
        id: c.id,
        name: c.name || '',
        ageText: c.raw_age_text || c.ageText || '',
        birthDate: c.birth_date ? new Date(c.birth_date).toISOString().split('T')[0] : (c.birthDate || ''),
        birthDateTouched: false,
      }));
    }
    return [];
  });

  // [ISU-1/D2] Id anak existing yang dihapus user di form ini. Default [] = tidak ada hapus;
  // hanya terisi saat user menekan tombol hapus pada baris ber-id dan mengonfirmasi.
  const [removedChildIds, setRemovedChildIds] = useState<string[]>([]);

  // Smart Coordinate Assistant states
  const [mapsUrlInput, setMapsUrlInput] = useState('');
  const { isResolving: mapsUrlResolving, resolve: resolveMapsUrl } = useMapsShortlinkResolver();
  const [gettingGps, setGettingGps] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [showManualCoords, setShowManualCoords] = useState(false);
  const [refreshingChatLoc, setRefreshingChatLoc] = useState(false);

  const lastSyncKeyRef = useRef<string | null>(null);
  const syncKey = `${customer.id}::${resetKey ?? ''}`;

  useEffect(() => {
    if (lastSyncKeyRef.current === syncKey) return; // SSE re-render: jangan timpa form kotor
    lastSyncKeyRef.current = syncKey;

    setFormData({
      name: customer.name || '',
      phone: customer.phone || '',
      address: customer.address || customer.preferences?.address || customer.preferences?.full_address || '',
      kelurahan: customer.kelurahan || '',
      kecamatan: customer.kecamatan || '',
      kota: customer.kota || '',
      zipcode: customer.zipcode || '',
      landmark: customer.landmark || customer.preferences?.landmark || customer.preferences?.address_notes || '',
      lat: customer.lat !== null && customer.lat !== undefined ? String(customer.lat) : '',
      lng: customer.lng !== null && customer.lng !== undefined ? String(customer.lng) : '',
    });

    // [ISU-1/D2] Buka edit untuk customer lain / muat ulang: reset permintaan hapus anak.
    // Saat detail belum termuat (children kosong) removed_child_ids tetap [] — tidak ada hapus.
    setRemovedChildIds([]);

    const rawList = customer.children || customer.preferences?.children || [];
    if (Array.isArray(rawList) && rawList.length > 0) {
      setChildren(
        rawList.map((c: any) => ({
          id: c.id,
          name: c.name || '',
          ageText: c.raw_age_text || c.ageText || '',
          birthDate: c.birth_date ? new Date(c.birth_date).toISOString().split('T')[0] : (c.birthDate || ''),
          birthDateTouched: false,
        }))
      );
    } else {
      setChildren([]);
    }
  }, [syncKey, customer]);

  const handleChange = (field: string, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const handleAddChild = () => {
    setChildren((prev) => [
      ...prev,
      {
        name: '',
        ageText: '',
        birthDate: '',
        birthDateTouched: false,
      },
    ]);
  };

  const handleChildChange = (index: number, field: keyof EditableChildItem, value: string) => {
    setChildren((prev) => {
      const updated = [...prev];
      updated[index] = {
        ...updated[index],
        [field]: value,
        // [ISU-1/D2] Ubah tanggal lahir = satu-satunya pemicu pengiriman key `birthDate` untuk anak existing.
        ...(field === 'birthDate' ? { birthDateTouched: true } : {}),
      };
      return updated;
    });
  };

  const handleRemoveChild = async (index: number) => {
    const target = children[index];
    // [ISU-1/D2] Baris ber-id mutable di server: wajib konfirmasi + catat id-nya ke removed_child_ids.
    // Baris baru (belum tersimpan, tanpa id) cukup dibuang dari form tanpa perintah hapus ke server.
    if (target?.id) {
      const ok = await confirm({
        title: 'Hapus Data Anak?',
        message: `Data anak "${target.name || 'ini'}" akan dihapus permanen saat perubahan disimpan. Lanjutkan?`,
        confirmText: 'Ya, Hapus',
        cancelText: 'Batal',
        danger: true,
      });
      if (!ok) return;
      const removedId = target.id;
      setRemovedChildIds((prev) => (prev.includes(removedId) ? prev : [...prev, removedId]));
    }
    setChildren((prev) => prev.filter((_, i) => i !== index));
  };

  // Smart Maps URL Parser - calls unified hook (shortlink + coordinate + geocode fallback)
  const handlePasteMapsUrl = async (val: string) => {
    setMapsUrlInput(val);
    if (!val || val.trim().length < 5) return;

    const result = await resolveMapsUrl(val);
    if (result) {
      setFormData((prev) => ({
        ...prev,
        lat: String(result.lat),
        lng: String(result.lng),
        kelurahan: result.kelurahan || prev.kelurahan,
        kecamatan: result.kecamatan || prev.kecamatan,
        kota: result.kota || prev.kota,
      }));
      setGpsAccuracy(null);
    }
  };

  // Kunci GPS Perangkat Sekarang
  const handleLockGps = async () => {
    setGettingGps(true);
    try {
      const loc = await getCurrentDeviceLocation(10000);
      setFormData((prev) => ({
        ...prev,
        lat: String(loc.lat),
        lng: String(loc.lng),
      }));
      setGpsAccuracy(loc.accuracy);
      toast(`Titik GPS berhasil dikunci (Akurasi: ±${loc.accuracy}m)!`, 'success');
    } catch (err: any) {
      toast(err.message || 'Gagal mengunci GPS.', 'error');
    } finally {
      setGettingGps(false);
    }
  };

  const handleRefreshFromChat = async () => {
    if (!customer.id) { toast('Customer ID tidak ditemukan', 'error'); return; }
    setRefreshingChatLoc(true);
    try {
      const res: any = await apiRequest(`/api/admin/customers/${customer.id}/refresh-location`, { method: 'POST' });
      if (res?.success && res?.data) {
        const d = res.data;
        setFormData((prev) => ({
          ...prev,
          lat: String(d.lat),
          lng: String(d.lng),
          kelurahan: d.kelurahan || prev.kelurahan,
          kecamatan: d.kecamatan || prev.kecamatan,
          kota: d.kota || prev.kota,
        }));
        toast(res.message || `Lokasi diperbarui: ${d.sourceLabel}: ${d.distanceKm.toFixed(2)} km`, 'success');
      } else {
        toast(res?.error || 'Gagal refresh lokasi', 'error');
      }
    } catch (err: any) {
      toast(err?.message || 'Gagal refresh lokasi', 'error');
    } finally {
      setRefreshingChatLoc(false);
    }
  };

  // Cari Koordinat dari Alamat via Backend Geocoding (gazetteer + Google Maps)
  const handleGeocodeFromAddress = async () => {
    const addressQuery = [formData.address, formData.kelurahan, formData.kecamatan, formData.kota]
      .filter(Boolean)
      .join(', ');
    if (!addressQuery || addressQuery.trim().length < 3) {
      toast('Isi nama Kelurahan atau Kecamatan terlebih dahulu untuk mencari titik.', 'info');
      return;
    }

    setGeocoding(true);
    try {
      const res: any = await apiRequest('/api/admin/customers/resolve-location', {
        method: 'POST',
        body: JSON.stringify({ text: addressQuery }),
      });
      if (res?.success && res?.data) {
        const d = res.data;
        setFormData((prev) => ({
          ...prev,
          lat: String(d.lat),
          lng: String(d.lng),
          kelurahan: d.kelurahan || prev.kelurahan,
          kecamatan: d.kecamatan || prev.kecamatan,
          kota: d.kota || prev.kota,
        }));
        setGpsAccuracy(null);
        toast(`Titik koordinat ditemukan untuk ${formData.kelurahan || formData.kecamatan}!`, 'success');
      } else {
        toast(res?.error || 'Titik tidak ditemukan untuk alamat ini. Coba tempel link Google Maps.', 'info');
      }
    } catch (err: any) {
      toast(err?.message || 'Gagal mencari titik alamat.', 'error');
    } finally {
      setGeocoding(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const coordsOrAddressChanged =
      (formData.address.trim() || null) !== (customer.address || customer.preferences?.address || null) ||
      (formData.kelurahan.trim() || null) !== (customer.kelurahan || null) ||
      (formData.lat ? parseFloat(formData.lat) : null) !== customer.lat ||
      (formData.lng ? parseFloat(formData.lng) : null) !== customer.lng;

    const message = coordsOrAddressChanged
      ? 'Perubahan profil dan lokasi akan disimpan. Bila customer memiliki jadwal kunjungan aktif, jadwal akan otomatis diselaraskan ke alamat/titik koordinat baru ini.'
      : 'Yakin ingin menyimpan perubahan profil customer dan data anak ini?';

    const confirmed = await confirm({
      title: 'Simpan Perubahan?',
      message,
      confirmText: 'Ya, Simpan',
      cancelText: 'Batal',
    });
    if (!confirmed) return;

    setSaving(true);
    try {
      const payload = {
        name: formData.name.trim() || null,
        phone: formData.phone.trim() || customer.phone,
        address: formData.address.trim() || null,
        kelurahan: formData.kelurahan.trim() || null,
        kecamatan: formData.kecamatan.trim() || null,
        kota: formData.kota.trim() || null,
        zipcode: formData.zipcode.trim() || null,
        landmark: formData.landmark.trim() || null,
        lat: formData.lat ? parseFloat(formData.lat) : null,
        lng: formData.lng ? parseFloat(formData.lng) : null,
        // [ISU-1/D2] `children` = upsert list. Anak existing yang tanggal lahirnya tidak diubah
        // user TIDAK dikirim key `birthDate`-nya agar server mempertahankan nilai lama;
        // anak baru selalu mengirim `birthDate` (string terpilih atau null).
        children: children
          .filter((c) => c.name && c.name.trim().length > 0)
          .map((c) => ({
            id: c.id,
            name: c.name.trim(),
            raw_age_text: c.ageText?.trim() || null,
            ageText: c.ageText?.trim() || null,
            ...(c.id
              ? (c.birthDateTouched ? { birthDate: c.birthDate || null } : {})
              : { birthDate: c.birthDate || null }),
          })),
        removed_child_ids: removedChildIds,
      };

      await onSave(payload);
    } catch (err: any) {
      toast(`Gagal menyimpan: ${err.message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    onCancel();
  };

  return (
    <Modal
      open
      onClose={handleCancel}
      variant="sheet"
      size="lg"
      bodyClassName="p-0 overflow-hidden flex-1 flex flex-col min-h-0"
      title="Edit Data Customer & Anak"
      subtitle="Perbarui profil bunda, kontak, alamat, dan data anak/pasien"
    >

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-5 overflow-y-auto flex-1 text-xs">
          {/* Section 1: Profil Bunda & Kontak */}
          <div className="p-3.5 bg-surface-2 border border-divider rounded-2xl space-y-3">
            <h4 className="font-bold text-ink text-xs flex items-center space-x-1.5 uppercase tracking-wider">
              <User size={13} className="text-accent" />
              <span>Data Bunda & Kontak</span>
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink">Nama Lengkap Bunda</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => handleChange('name', e.target.value)}
                  placeholder="Contoh: Bunda Sari Waru"
                  className={FIELD_INPUT_SURFACE}
                  disabled={saving || loading}
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink flex items-center space-x-1">
                  <Phone size={11} className="text-accent" />
                  <span>No. WhatsApp</span>
                </label>
                <input
                  type="text"
                  value={formData.phone}
                  onChange={(e) => handleChange('phone', e.target.value)}
                  placeholder="Contoh: 08123456789 atau 628123456789"
                  className={`${FIELD_INPUT_SURFACE} font-mono`}
                  disabled={saving || loading}
                />
              </div>
            </div>
          </div>

          {/* Section 2: Data Bayi / Anak (Dynamic List) */}
          <div className="p-3.5 bg-success-soft border border-success-line rounded-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-success text-xs flex items-center space-x-1.5 uppercase tracking-wider">
                <Baby size={14} className="text-success" />
                <span>Data Pasien (Bayi / Anak)</span>
              </h4>
              <button
                type="button"
                onClick={handleAddChild}
                className="px-2.5 py-1 bg-surface hover:bg-success-soft dark:hover:bg-fill-1 border border-success-line dark:border-divider text-success rounded-lg text-[11px] font-bold transition flex items-center space-x-1 shadow-2xs cursor-pointer"
              >
                <Plus size={12} />
                <span>Tambah Anak</span>
              </button>
            </div>

            {children.length === 0 ? (
              <div className="p-4 bg-white/80 dark:bg-surface-2/80 border border-dashed border-success-line dark:border-divider rounded-xl text-center">
                <p className="text-[11px] text-ink-2">Belum ada data anak terdaftar.</p>
                <button
                  type="button"
                  onClick={handleAddChild}
                  className="mt-1.5 text-[11px] text-success font-bold hover:underline inline-flex items-center space-x-1 cursor-pointer"
                >
                  <Plus size={12} />
                  <span>+ Tambah Data Anak Sekarang</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {children.map((child, idx) => (
                  <div key={child.id || `child-row-${idx}`} className="p-3 bg-surface border border-success-line dark:border-divider rounded-xl space-y-2 relative shadow-2xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold text-success uppercase tracking-wider">
                        Anak #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveChild(idx)}
                        className="p-1 text-danger hover:bg-danger-soft rounded-md transition cursor-pointer"
                        title="Hapus data anak ini"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="block text-[10px] font-semibold text-ink dark:text-ink-3">Nama Bayi / Anak</label>
                        <input
                          type="text"
                          value={child.name}
                          onChange={(e) => handleChildChange(idx, 'name', e.target.value)}
                          placeholder="Contoh: Adek Kenzo"
                          className="w-full px-2.5 py-1.5 bg-surface dark:bg-fill-1 border border-divider rounded-lg text-xs text-ink focus:outline-none focus:border-success"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[10px] font-semibold text-ink dark:text-ink-3">Usia / Umur</label>
                        <input
                          type="text"
                          value={child.ageText}
                          onChange={(e) => handleChildChange(idx, 'ageText', e.target.value)}
                          placeholder="Contoh: 6 bulan / 2 tahun"
                          className="w-full px-2.5 py-1.5 bg-surface dark:bg-fill-1 border border-divider rounded-lg text-xs text-ink focus:outline-none focus:border-success"
                        />
                      </div>
                    </div>

                    {/* [ISU-1/D2] Tanggal lahir: mengubah input ini yang menandai baris sebagai touched.
                        Dikosongkan dari tanggal terisi = minta server mengosongkan birth_date. */}
                    <div className="space-y-1 sm:max-w-[220px]">
                      <label className="block text-[10px] font-semibold text-ink dark:text-ink-3">Tanggal Lahir (opsional)</label>
                      <input
                        type="date"
                        value={child.birthDate || ''}
                        onChange={(e) => handleChildChange(idx, 'birthDate', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-surface dark:bg-fill-1 border border-divider rounded-lg text-xs text-ink focus:outline-none focus:border-success"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Section 3: Alamat Lengkap & Area */}
          <div className="p-3.5 bg-surface-2 border border-divider rounded-2xl space-y-3">
            <h4 className="font-bold text-ink text-xs flex items-center space-x-1.5 uppercase tracking-wider">
              <Home size={13} className="text-accent" />
              <span>Alamat Lengkap & Wilayah</span>
            </h4>

            {/* Alamat Lengkap */}
            <div className="space-y-1">
              <label className="block text-[11px] font-bold text-ink">Alamat Lengkap (Jalan, RT/RW, No. Rumah)</label>
              <textarea
                rows={2}
                value={formData.address}
                onChange={(e) => handleChange('address', e.target.value)}
                placeholder="Contoh: Jl. Gayungsari Timur No. 12 RT 03 RW 01"
                className={FIELD_INPUT_SURFACE}
                disabled={saving || loading}
              />
            </div>

            {/* Kelurahan & Kecamatan */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink">Kelurahan / Desa</label>
                <input
                  type="text"
                  value={formData.kelurahan}
                  onChange={(e) => handleChange('kelurahan', e.target.value)}
                  placeholder="Contoh: Waru"
                  className={FIELD_INPUT_SURFACE}
                  disabled={saving || loading}
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink">Kecamatan</label>
                <input
                  type="text"
                  value={formData.kecamatan}
                  onChange={(e) => handleChange('kecamatan', e.target.value)}
                  placeholder="Contoh: Waru"
                  className={FIELD_INPUT_SURFACE}
                  disabled={saving || loading}
                />
              </div>
            </div>

            {/* Kota & Patokan */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink">Kota / Kabupaten</label>
                <input
                  type="text"
                  value={formData.kota}
                  onChange={(e) => handleChange('kota', e.target.value)}
                  placeholder="Contoh: Sidoarjo atau Surabaya"
                  className={FIELD_INPUT_SURFACE}
                  disabled={saving || loading}
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink">Patokan Rumah (Ciri Bangunan / Pagar)</label>
                <input
                  type="text"
                  value={formData.landmark}
                  onChange={(e) => handleChange('landmark', e.target.value)}
                  placeholder="Contoh: Pagar hitam samping masjid"
                  className={FIELD_INPUT_SURFACE}
                  disabled={saving || loading}
                />
              </div>
            </div>
          </div>

          {/* Section 4: Asisten Titik Koordinat GPS & Google Maps */}
          <div className="p-3.5 bg-surface-2 border border-divider rounded-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-ink text-xs flex items-center space-x-1.5 uppercase tracking-wider">
                <Crosshair size={13} className="text-accent" />
                <span>Titik Koordinat GPS (Untuk Rute & Ongkir)</span>
              </h4>
              <span className="text-[10px] text-ink-3 font-mono">
                {formData.lat && formData.lng ? 'TERHUBUNG' : 'BELUM ADA'}
              </span>
            </div>

            {/* Smart Paste Maps URL */}
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold text-ink-2 flex items-center gap-1">
                <Link2 size={11} className="text-accent" />
                <span>Tempel Link Google Maps (Shareloc WA / Maps)</span>
              </label>
              <div className="flex space-x-1.5">
                <input
                  type="text"
                  value={mapsUrlInput}
                  onChange={(e) => handlePasteMapsUrl(e.target.value)}
                  placeholder="https://maps.google.com/?q=-7.3488,112.7516"
                  className="flex-1 px-3 py-2 bg-surface border border-divider rounded-xl text-xs text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent shadow-2xs transition"
                />
                <button
                  type="button"
                  onClick={() => handlePasteMapsUrl(mapsUrlInput)}
                  disabled={mapsUrlResolving || !mapsUrlInput.trim()}
                  className="px-3 py-2 bg-surface hover:bg-accent-soft dark:hover:bg-fill-2 border border-divider text-accent rounded-xl text-xs font-bold transition flex items-center gap-1 shadow-2xs disabled:opacity-50 cursor-pointer"
                  title="Cari koordinat dari tautan"
                >
                  {mapsUrlResolving ? <Loader size={12} className="animate-spin" /> : <Search size={12} />}
                  <span>Cek</span>
                </button>
              </div>
              {mapsUrlResolving && (
                <p className="text-[11px] text-accent flex items-center gap-1.5 animate-pulse mt-1">
                  <Loader size={12} className="animate-spin" />
                  <span>Sedang mengurai tautan & mencari lokasi Google Maps...</span>
                </p>
              )}
            </div>

            {/* Quick Actions: Lock GPS & Geocode */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleLockGps}
                disabled={gettingGps}
                className="py-2 px-3 bg-surface hover:bg-accent-soft dark:hover:bg-fill-2 border border-divider text-accent rounded-xl text-[11px] font-bold transition flex items-center justify-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
              >
                {gettingGps ? <Loader size={12} className="animate-spin" /> : <Crosshair size={12} />}
                <span>{gettingGps ? 'Mengunci GPS...' : 'Kunci GPS Perangkat'}</span>
              </button>

              <button
                type="button"
                onClick={handleGeocodeFromAddress}
                disabled={geocoding}
                className="py-2 px-3 bg-surface hover:bg-fill-1 border border-divider text-ink-2 rounded-xl text-[11px] font-bold transition flex items-center justify-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
              >
                {geocoding ? <Loader size={12} className="animate-spin" /> : <Search size={12} />}
                <span>{geocoding ? 'Mencari...' : 'Cari Titik Alamat'}</span>
              </button>
            </div>
            <button
              aria-label="Isi koordinat otomatis dari riwayat chat"
              type="button"
              onClick={handleRefreshFromChat}
              disabled={refreshingChatLoc}
              className="w-full py-2 px-3 bg-accent-soft hover:bg-accent-soft dark:hover:bg-accent-hover/30 border border-accent/30 dark:border-accent/50 text-accent rounded-xl text-[11px] font-bold transition flex items-center justify-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
              title="Ambil koordinat paling valid dari riwayat chat (Bidan → Customer → DB → Geocoding) dan isi otomatis"
            >
              {refreshingChatLoc ? <Loader size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              <span>{refreshingChatLoc ? 'Memperbarui...' : ' Ambil dari Shareloc Chat / Refresh'}</span>
            </button>

            {/* Current Coordinate Badge */}
            {formData.lat && formData.lng ? (
              <div className="p-2.5 bg-bubble-out/70 dark:bg-accent-soft border border-accent/40 dark:border-accent/50 rounded-xl flex items-center justify-between text-xs text-accent">
                <div className="flex items-center space-x-1.5 font-mono font-bold">
                  <CheckCircle2 size={14} className="text-accent shrink-0" />
                  <span>Titik: {formatCoord(parseFloat(formData.lat))}, {formatCoord(parseFloat(formData.lng))}</span>
                  {gpsAccuracy && <span className="text-[10px] text-ink-2 font-normal">(±{gpsAccuracy}m)</span>}
                </div>
                <button
                  type="button"
                  onClick={() => setFormData((prev) => ({ ...prev, lat: '', lng: '' }))}
                  className="text-[10px] text-danger hover:underline font-semibold cursor-pointer"
                >
                  Hapus
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-ink-3 italic">
                Belum ada titik koordinat. Gunakan tombol di atas atau tempel link Maps.
              </p>
            )}

            {/* Collapsible Manual Input */}
            <div>
              <button
                type="button"
                onClick={() => setShowManualCoords(!showManualCoords)}
                className="text-[11px] text-ink-2 hover:text-ink dark:hover:text-ink font-semibold flex items-center gap-1 transition cursor-pointer"
              >
                <span>{showManualCoords ? 'Sembunyikan Input Manual' : 'Input Koordinat Manual (Angka)'}</span>
                {showManualCoords ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>

              {showManualCoords && (
                <div className="grid grid-cols-2 gap-2 mt-2 pt-2 border-t border-divider">
                  <div className="space-y-1">
                    <label className="block text-[10px] text-ink-3">Latitude</label>
                    <input
                      type="text"
                      value={formData.lat}
                      onChange={(e) => handleChange('lat', e.target.value)}
                      placeholder="-7.3488"
                      className="w-full px-3 py-2 bg-surface border border-divider rounded-xl text-xs text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent shadow-2xs transition"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[10px] text-ink-3">Longitude</label>
                    <input
                      type="text"
                      value={formData.lng}
                      onChange={(e) => handleChange('lng', e.target.value)}
                      placeholder="112.7516"
                      className="w-full px-3 py-2 bg-surface border border-divider rounded-xl text-xs text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent shadow-2xs transition"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="flex space-x-2 pt-2 border-t border-divider bg-surface-2 -mx-4 sm:-mx-5 -mb-4 sm:-mb-5 p-4 mt-2 sticky bottom-0 safe-bottom-padding z-10">
            <button
              type="button"
              onClick={handleCancel}
              disabled={saving || loading}
              className="flex-1 py-2.5 px-4 rounded-xl border border-divider text-ink-2 font-semibold text-xs hover:bg-fill-1 transition disabled:opacity-50 bg-surface shadow-2xs cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving || loading || mapsUrlResolving}
              className="flex-1 py-2.5 px-4 rounded-xl bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-xs flex items-center justify-center space-x-1.5 transition shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              {saving || loading ? (
                <>
                  <Loader size={14} className="animate-spin" />
                  <span>Menyimpan...</span>
                </>
              ) : (
                <>
                  <Save size={14} />
                  <span>Simpan Perubahan</span>
                </>
              )}
            </button>
          </div>
        </form>
    </Modal>
  );
};