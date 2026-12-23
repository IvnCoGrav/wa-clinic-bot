# ADR 0008: Presisi & Privasi Koordinat, Seam Bukti Lokasi Tunggal, dan Presedensi Navigasi Tugas

## Status
Accepted (2026-12-23) - **termasuk perubahan kebijakan privasi (D6)**.

## Konteks & Masalah
Lokasi pelanggan adalah data paling kritis untuk homecare, tetapi sebelum perbaikan ini:
1. Koordinat yang dikirim ke staf dibulatkan 2 desimal (±1,1 km) di `pii-masker.ts` - bidan bisa dinavigasi ke titik yang salah.
2. Ekstraksi lokasi tersebar di banyak call-site dengan parser berbeda (link Google Maps, pin mentah), sehingga pin bisa dipersist dari pesan yang bukan bagian dari giliran obrolan.
3. Sinkronisasi riwayat tidak meng-ingest pin GPS lama; live location diperlakukan sama dengan pin statis sehingga bisa menimpa teks alamat.
4. Kartu tugas memakai koordinat kartu reservasi walau profil customer punya pin GPS yang lebih baru - terapis berangkat ke alamat lama.
5. Status bukti lokasi tidak terlihat di log (skip senyap).

## Keputusan
1. **D6 - presisi koordinat (perubahan kebijakan privasi):** koordinat TIDAK dibulatkan lagi saat dikirim ke staf yang berwenang; dashboard menampilkan presisi penuh (`formatCoord`). Ini disengaja: pin lokasi adalah data operasional yang dibutuhkan untuk navigasi keselamatan. **Teks alamat tetap disensor** (`maskAddress`) - kebijakan membuka alamat penuh adalah keputusan produk terpisah (Known #405). Penyamaran nomor HP/nama tidak berubah.
2. **Seam bukti lokasi tunggal:** `src/domain/location-evidence.ts` (registry `location.evidence_seam`) mengekstrak bukti dari teks bebas dengan urutan deterministik `maps_url` > `geo_uri` > `pin_coords` (mendukung `geo:` URI RFC 5870). Resolusi dipusatkan di `location-resolver.service.ts`; `evidenceMatchesIncoming` memastikan pin yang dipersist memang berasal dari pesan giliran itu. Call-site baru wajib memakai seam ini, bukan parser sendiri.
3. **D8 - history sync:** pin INBOUND dari sinkronisasi riwayat di-ingest lewat seam kanonis dengan `source: 'history'`, TANPA `markShareLocationSent`/notifikasi, dan dengan guard `history_older_than_current_pin` agar riwayat tidak menimpa pin yang lebih baru.
4. **D5 - live location:** `isLive` dan `accuracyM` dibawa end-to-end dari payload provider sampai ingest. Live location tidak menulis teks alamat (`allowAddressWrite = sameHouse && !isLive`) karena snapshot live bergerak dan bukan bukti alamat.
5. **D5(a) - presedensi navigasi:** `resolveTaskNavCoords` (`src/domain/task-navigation.ts`, registry `location.task_navigation`) boleh memakai pin GPS profil terverifikasi yang LEBIH BARU dari kartu untuk **navigasi** pada reservasi aktif, dengan penanda `addressSource: 'profile_newer_pin'` dan chip di UI. **A-015 tetap:** `reservation.customer_address_id` dan `delivery_fee` tidak diubah - teks alamat dan tagihan booking tetap milik kartu.
6. **Outbound pin tidak di-ingest otomatis:** pin lokasi yang dikirim staf dari HP bukan bukti lokasi customer; hanya refresh manual/input yang menulis. Perilaku dicatat lewat event `OUTBOUND_LOCATION_NOT_INGESTED`.
7. **Tidak mengekstrak EXIF gambar, vCard ADR/GEO, atau plus-code telanjang** sampai ada contoh data nyata yang terverifikasi; link shareloc `whatsapp.com`/`s.whatsapp.net` juga belum didukung karena formatnya belum terverifikasi.
8. **`buildAddressKey` tetap 5 desimal** (~1,1 m) karena fungsi itu kunci identitas/dedupe rumah yang harus toleran jitter GPS - bukan koordinat navigasi. Plus-code 7 desimal tidak material untuk identitas rumah.

## Konsekuensi & Mitigasi
- **Privasi:** koordinat presisi penuh kini terlihat oleh staf/admin terautentikasi di dashboard dan PWA staf. Diterima karena kebutuhan navigasi; teks alamat, nama, dan nomor HP tetap disamarkan. Bila kebijakan berubah, perubahan harus di level `pii-masker` (satu seam), bukan per-layar.
- **Konsistensi:** satu resolver untuk kartu tugas, itinerary, upcoming/completed, dan watchdog (`tests/unit/task-nav-pin-precedence.test.ts`), sehingga kartu dan watchdog tidak bisa menunjuk titik berbeda.
- **Data:** provenance pin disimpan di `preferences.location_pin_source`/`_is_live`/`_accuracy_m`/`_captured_at`; lifecycle reservasi dapat membedakan GPS vs estimasi. Tanpa migrasi baru (preferences JSON).
- **Sisa risiko:** link shareloc WhatsApp belum didukung (Known #407); EXIF/vCard/plus-code telanjang belum (Known #406); outbound pin tidak otomatis (Known #410); error ingest lokasi wajib audit/`console.error`, bukan `logBestEffortError` (Known #411).
