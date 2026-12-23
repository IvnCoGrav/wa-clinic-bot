# ADR 0007: Kontrak Pencarian Customer Kanonis Tanpa Kolom Skema Baru

## Status
Accepted (2026-12-23)

## Konteks & Masalah
Pencarian customer dipakai di beberapa surface (Customer Database admin, daftar percakapan LiveChat, dan pemanggilan service internal) dengan perilaku yang tidak seragam: pencarian multi-kata bisa cocok di satu layar tetapi tidak di layar lain, variasi penulisan nomor HP tidak konsisten, dan alamat yang tersimpan di JSON `preferences` tidak dapat dicari case-insensitive melalui API filter Prisma biasa (`JsonFilterBase` tidak menyediakan `mode: 'insensitive'`). Selain itu customer yang di-arsipkan (soft-delete) tidak bisa ditampilkan kembali dari UI.

## Keputusan
1. **Satu modul kontrak kanonis** `src/domain/customer-search.ts` (registry `customer.search_contract`) yang menjadi satu-satunya sumber aturan: tokenisasi multi-kata, varian nomor HP, escape wildcard LIKE, penyusunan klausa per field, builder `where` untuk customer dan conversation, pencocokan in-memory untuk fallback, serta resolver pref-match alamat JSON.
2. **Tanpa kolom/tabel/migrasi baru (D7)**, karena skema yang ada sudah menyimpan semua data dan kebutuhan pencarian belum menuntut index khusus.
3. **Pencarian alamat JSON memakai `$queryRaw` berparameter** (bukan string interpolation) dengan `ESCAPE '!'` untuk menetralkan wildcard LIKE dan `LIMIT 2000`. Bila query JSON gagal, sistem mencatat event `CUSTOMER_SEARCH_PREF_JSON_DEGRADED` dan tetap mencari di field non-JSON - tidak pernah menelan kegagalan secara senyap.
4. **Toggle arsip (D4):** parameter `includeArchived` di `GET /api/admin/customers` dan checkbox "Tampilkan arsip (terhapus)" di `CustomerDatabase.tsx`. Customer sandbox dan staf internal tetap tersembunyi walau toggle aktif.

## Konsekuensi & Mitigasi
- **Positif:** perilaku pencarian identik di semua surface, diuji adversarial (`tests/unit/customer-search-contract.test.ts`), tanpa risiko migrasi.
- **Trade-off 1 - raw SQL:** menambah permukaan query yang harus dirawat; dimitigasi dengan parameterisasi penuh, delimiter escape tetap, dan test kontrak.
- **Trade-off 2 - LIMIT 2000:** customer di luar 2000 baris hasil pref-match tidak akan cocok lewat alamat JSON (masih bisa cocok lewat nama/HP). Bila volume alamat JSON tumbuh, jalur upgrade adalah kolom generated + index (migrasi baru) - keputusan ditunda sampai ada bukti kebutuhan.
- **Trade-off 3:** `includeArchived=true` hanya membuka customer terarsip operasional; data sandbox/internal tetap tidak terekspos.
