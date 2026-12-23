# ADR 0006: Penghapusan Anak Eksplisit, Lompat Kutipan LiveChat, dan Tanpa Backfill `birth_date`

## Status
Accepted (2026-12-23)

## Konteks & Masalah
Tiga kebocoran data/UX ditemukan pada audit 2026-12-23:
1. **Anak hilang saat edit profil.** Endpoint update customer memperlakukan `children` sebagai daftar pengganti penuh: anak yang tidak dikirim form (karena form parsial atau hanya menampilkan sebagian) dihapus diam-diam (*delete by omission*). Form edit juga tidak punya cara menyatakan "anak ini memang dihapus".
2. **Klik kutipan tidak melompat.** Di Live Chat, menekan preview pesan yang dikutip tidak membawa staf ke pesan asli. Penyebabnya: id kutipan dari WAHA adalah *serialized key* yang berbeda dari id pesan di database, sehingga pencocokan langsung selalu gagal (terutama untuk target di luar jendela pesan yang dimuat).
3. **`birth_date` anak historis NULL.** Banyak baris anak lama tidak punya `birth_date`; usia dihitung dari sumber berbeda-beda di beberapa layar.

## Keputusan
1. **Kontrak update anak (D2):** `children` bermakna **UPSERT list**, bukan daftar pengganti. Penghapusan **hanya** terjadi bila id disebut eksplisit di `removed_child_ids`. Form edit mengirim id yang benar-benar dihapus pengguna, bukan menyimpulkan dari selisih daftar. Fallback penyimpanan memori wajib memakai aturan paritas yang sama dengan jalur database.
2. **Pointer anak:** `Child.reservation_id`/`last_reservation_id` mengikuti reservasi terbaru agar relasi `reservation.children` tidak lepas; `first_reservation_id` tetap abadi sebagai riwayat pertama. Pembacaan anak di semua surface memakai proyeksi kanonis `src/domain/child-display.ts`.
3. **Lompat kutipan (D1):** server me-resolve id kutipan ke id internal (`withResolvedQuotedIds`) dan mengembalikan `focusResolvedMessageId`; frontend mencoba kunci berurutan (`id` lalu `wa_message_id` via `resolveQuotedJumpKeys`), memuat jendela fokus bila target di luar jendela, dan memberi umpan balik `onJumpFailed` bila target tidak ditemukan. **Scope:** hanya LiveChat admin; PWA staf (`StaffChatBubble`) tetap non-interaktif karena `StaffChatThread.tsx` tidak mengoper callback `onJumpQuoted` (prop opsional).
4. **Tanpa backfill massal (D3):** `birth_date` historis NULL **tidak** di-backfill. Usia anak memakai satu sumber `current_age` (`computeCurrentAge`); `birth_date` diisi bertahap lewat form edit (input `birthDate`) saat data anak disentuh.

## Konsekuensi & Mitigasi
- **Positif:** tidak ada lagi kehilangan data anak karena form parsial; klik kutipan konsisten di Live Chat admin dan PWA staf; tidak ada migrasi/backfill berisiko.
- **Kontrak API berubah:** klien yang ingin menghapus anak wajib mengirim `removed_child_ids`; klien lama yang hanya mengirim `children` tidak lagi menghapus apa pun (aman, tetapi penghapusan tidak jalan sampai klien diperbarui).
- **Biaya query kutipan:** maksimal satu query `in` ter-dedupe per halaman pesan; target lintas percakapan sengaja tidak di-resolve (scoped).
- **Sisa:** akurasi usia anak historis bergantung `raw_age_text` sampai `birth_date` diisi; jumlah baris NULL dicatat di Known Issue #408 (DB live tidak dapat diakses dari mesin pengembangan, angka belum diverifikasi ulang).
- **Sisa teknis:** snapshot arsip reservasi masih memakai `reservation.children` langsung (bukan proyeksi `child-display`) - potensi beda konsistensi bila format anak berubah; dicatat dan belum diubah.
