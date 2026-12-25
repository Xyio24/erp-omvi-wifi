# UAT 07: Sales / AE

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran Sales)

Sales menginput calon pelanggan (lead) dan memantau kemajuannya. Sales **boleh membaca** data pelanggan tetapi **tidak boleh menulis**;
NIK dan isi foto KTP **tidak** terlihat oleh sales. Aturan keselamatan di [README.md](README.md).

Tanda: `[ ] Lulus` / `[ ] Gagal`.

## A. Masuk dan menu

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Masuk dengan akun sales | Menu terbatas: Dashboard, Pelanggan (baca), Lead & Sales, Work Order (hanya milik lead sendiri), Topologi FTTH, Peta Jaringan | [ ] Lulus [ ] Gagal | |
| A2 | Cari menu **Kasir**, **Penagihan**, **Keuangan**, **Pengaturan**, **Pegawai & Akses**, **Laporan** | Tidak ada di menu; membuka alamatnya langsung ditolak atau menampilkan "Tidak punya akses" | [ ] Lulus [ ] Gagal | |
| A3 | Buka **Dashboard** | Hanya angka bisnis umum; tidak ada pendapatan, kas, atau laba | [ ] Lulus [ ] Gagal | |

## B. Input lead

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | **Lead & Sales** > **Tambah lead**: nama "UJI Calon Dua", nomor HP penguji, alamat, **Paket**, **Rencana tanggal pasang**, titik rumah; **Simpan lead** | Lead tersimpan berstatus **Baru**; sumber default **Form sales** | [ ] Lulus [ ] Gagal | |
| B2 | Pilih **Sumber** | Hanya **Form sales** dan **Form AE** yang bisa dipilih (bukan Admin/Website/Migrasi) | [ ] Lulus [ ] Gagal | |
| B3 | Unggah **Foto rumah** dan foto KTP pada lead | Foto tersimpan. Isi foto KTP **tidak dapat dibuka** oleh sales (hanya owner, super admin, admin, kasir) | [ ] Lulus [ ] Gagal | |
| B4 | Isi nomor HP salah (huruf) | Ditolak dengan pesan "nomor tidak valid" | [ ] Lulus [ ] Gagal | |
| B5 | Isi titik rumah dengan format lapangan (mis. salin dari Google Maps) | Koordinat diterima dan dinormalisasi; di luar Indonesia ditolak | [ ] Lulus [ ] Gagal | |
| B6 | Klik **Cek coverage** pada lead | ODP terdekat dan jaraknya tampil; "Ter-cover." atau "Belum ter-cover." | [ ] Lulus [ ] Gagal | |

## C. Hanya lead milik sendiri

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | Buka daftar lead | Hanya lead milik sales ini yang tampil; lead sales lain tidak terlihat | [ ] Lulus [ ] Gagal | |
| C2 | Ubah data lead milik sendiri yang masih **Baru** | Tersimpan | [ ] Lulus [ ] Gagal | |
| C3 | Admin memproses lead (jadi **Dijadwalkan**), lalu sales mencoba mengubah | Tidak bisa diubah (hanya saat Baru); tidak ada tombol hapus | [ ] Lulus [ ] Gagal | |
| C4 | **Aksi lain** > **Batalkan lead** milik sendiri yang masih Baru | Status **Dibatalkan** | [ ] Lulus [ ] Gagal | |
| C5 | Buka detail lead milik sales lain lewat alamat langsung | Ditolak / tidak ditemukan | [ ] Lulus [ ] Gagal | |

## D. Membaca pelanggan dan WO

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| D1 | **Pelanggan**: buka satu profil | Ringkasan, Layanan, Perangkat, Lokasi tampil; tab **Tagihan** dan **Riwayat** tidak ada; NIK tidak tampil | [ ] Lulus [ ] Gagal | |
| D2 | Coba ubah data pelanggan | Tidak ada tombol ubah / simpan ditolak (sales hanya membaca) | [ ] Lulus [ ] Gagal | |
| D3 | **Work Order**: WO PSB dari lead sendiri | Terlihat (hanya baca); WO lain tidak terlihat | [ ] Lulus [ ] Gagal | |
| D4 | Setelah WO PSB divalidasi, buka lead | Status **Jadi pelanggan** dengan tautan ke pelanggan | [ ] Lulus [ ] Gagal | |
| D5 | **Topologi FTTH** dan **Peta Jaringan** | Terbuka (semua peran melihat struktur jaringan); pohon topologi menampilkan ID/nama pelanggan | [ ] Lulus [ ] Gagal | |

## E. Fee sales

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| E1 | Setelah WO PSB uji divalidasi (lihat [01-owner.md](01-owner.md) F2), minta owner/admin membuka **Keuangan > Fee & Cashback** | Fee AE/sales tercatat untuk sales pada lead itu sesuai nominal Pengaturan (0 bila belum diisi) | [ ] Lulus [ ] Gagal | |

## Hasil

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________
