# Laporan lanjutan & ekspor

Menu **Laporan** (`/laporan`) berisi enam laporan hanya-baca. Semua periode memakai **bulan penuh Asia/Jakarta**
(maksimal 36 bulan, bawaan 6 bulan berakhir di bulan berjalan). Laporan per-tanggal (piutang) memakai
parameter `asOf` (bawaan hari ini).

| Laporan | Isi |
| --- | --- |
| Pendapatan | per bulan, paket, area, kasir; tingkat tertagih; pergerakan MRR (baru, churn, naik/turun paket, aktif kembali, isolir) |
| Piutang | umur tunggakan (satu periode harga paket per layanan, keputusan #84), daftar tunggakan, kandidat cabut |
| Pelanggan | pertumbuhan & churn, retensi kohort PSB, status per area/ODP, pemakaian PON dan port ODP |
| Operasional | WO per jenis/status, durasi rata-rata, kinerja teknisi, tiket & SLA, MTTR alarm |
| Keuangan | arus kas per akun dan kategori, laba rugi sederhana (basis kas), komisi, kasbon berjalan |
| Inventaris | nilai stok, mutasi per barang, ONT per model/status, material per jenis WO dan per WO |

## Hak akses

Mengikuti `DASHBOARD_SECTION_ROLES` (lihat `reportAccess` di `packages/core/src/reports.ts`). Owner, super admin dan
admin melihat semuanya. Kasir tidak melihat laba, saldo kas, nilai stok, kinerja teknisi maupun jaringan; NOC tidak
melihat nominal uang; sales dan teknisi tidak punya laporan. Tabel yang tidak boleh dilihat tidak dikirim oleh API.

## API

- `GET /api/reports` katalog + pilihan filter.
- `GET /api/reports/:id?from=YYYY-MM&to=YYYY-MM&asOf=YYYY-MM-DD&areaId=&packageId=&table=&page=&pageSize=`
- `GET /api/reports/:id/export?format=csv|xlsx&table=...` CSV = satu tabel (pemisah `;`, BOM UTF-8, sel berawalan
  `= + - @` dinetralkan); XLSX = satu sheet per tabel (tanpa `table`) atau satu tabel. Tabel panjang dibatasi
  50.000 baris pada ekspor (header `X-Report-Truncated`). Setiap ekspor tercatat di audit log (`report.export`).

## Catatan perhitungan

- Nilai MRR memakai harga paket saat ini (riwayat harga tidak disimpan); ganti paket, isolir dan buka isolir manual
  dibaca dari audit log, buka isolir lewat pembayaran dari kolom `restored_from_isolation`.
- Tingkat tertagih: tagihan yang jatuh tempo (sampai tanggal acuan) di bulan itu = pembayaran dengan `period_start`
  di bulan itu + layanan yang jatuh tempo berikutnya masih di bulan itu.
- MTTR alarm memakai alarm akar dari mesin alarm NOC (tabel `alarms`, tanpa alarm anak dan peringatan sistem); kolom "Tertaut tiket/WO" menghitung alarm yang punya tiket otomatis. Pembayaran online (payment gateway) masuk kolom "Gateway" di laporan Pendapatan (metode `gateway`).
- Indeks: filter periode memakai indeks yang sudah ada (`payments.paid_at`, `cash_transactions.tx_date`,
  `stock_movements(item_id, moved_at)`, `audit_logs.at`). WO/tiket/alarm per `created_at` masih berupa pindai
  berurutan pada tabel kecil; indeks baru belum diperlukan pada skala data sekarang.
