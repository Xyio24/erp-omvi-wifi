# UAT 01: Owner

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran Owner)

Owner selalu lolos pemeriksaan peran, jadi daftar ini juga membuktikan hal-hal yang **hanya** owner/super admin boleh lakukan.
Baca dulu [README.md](README.md) (aturan keselamatan: semua perangkat tetap dry-run, WhatsApp tetap manual).

Tanda: `[ ] Lulus` / `[ ] Gagal`. Kolom Catatan diisi bila gagal atau ada hal yang perlu diingat.

## A. Masuk dan beranda

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Buka alamat ERP lalu masuk dengan email dan kata sandi owner | Masuk berhasil; menu **Dashboard** tampil | [ ] Lulus [ ] Gagal | |
| A2 | Lihat menu samping | Semua kelompok menu ada: Utama, Operasional, Jaringan, Sistem (termasuk **Status Server** dan **Kesiapan Go-Live**) | [ ] Lulus [ ] Gagal | |
| A3 | Buka **Dashboard** | Blok **Perlu tindakan** dan **Kondisi jaringan**, baris angka, dan grafik tampil tanpa pesan galat; angka pelanggan sesuai hasil migrasi | [ ] Lulus [ ] Gagal | |
| A3a | Di **Perlu tindakan**, klik satu baris (mis. "… work order menunggu validasi") | Halaman tujuan terbuka; baris berangka nol tidak tampil, dan bila semuanya nol tertulis "Tidak ada yang perlu ditindak sekarang." | [ ] Lulus [ ] Gagal | |
| A4 | Keluar lalu masuk dengan kata sandi salah | Ditolak dengan pesan galat; tidak bisa masuk | [ ] Lulus [ ] Gagal | |

## B. Kesiapan Go-Live

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | Buka **Kesiapan Go-Live** | Ringkasan "x dari y pemeriksaan wajib siap" dan delapan kelompok pemeriksaan tampil | [ ] Lulus [ ] Gagal | |
| B2 | Baca tiap item berstatus **Belum** / **Peringatan** | Setiap item punya penjelasan dan tautan ke halaman tempat memperbaikinya | [ ] Lulus [ ] Gagal | |
| B3 | Klik salah satu tautan (mis. "Pengaturan > Perusahaan") | Halaman tujuan terbuka | [ ] Lulus [ ] Gagal | |
| B4 | Perbaiki satu item (mis. isi nomor WhatsApp admin) lalu klik **Periksa ulang** | Item berubah menjadi **Siap**; hitungan ringkasan bertambah | [ ] Lulus [ ] Gagal | |
| B5 | Periksa bagian **Fitur opsional** | Pembayaran online, portal, GenieACS, hotspot, dan balasan otomatis inbox bertanda **Opsional** dan tidak mengubah hitungan wajib | [ ] Lulus [ ] Gagal | |

## C. Pengaturan (khusus owner/super admin)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | Buka **Pengaturan > Perusahaan**; isi nama, telepon, info rekening, dan nomor WhatsApp admin; **Simpan** | Tersimpan; nomor dinormalisasi (62...); nomor tidak valid ditolak dengan pesan | [ ] Lulus [ ] Gagal | |
| C2 | Buka **Pengaturan > Isolir** | Mode isolir = **manual** (bawaan); profil isolir = `ISOLIR` | [ ] Lulus [ ] Gagal | |
| C3 | Buka **Pengaturan > Fee & cashback**; isi nominal fee PSB/AE uji; Simpan | Tersimpan; nilai negatif ditolak | [ ] Lulus [ ] Gagal | |
| C4 | Buka **Pengaturan > Cara pembayaran (halaman publik)**; tambah satu rekening fiktif | Tersimpan; nomor rekening berisi huruf ditolak | [ ] Lulus [ ] Gagal | |
| C5 | Buka **Pengaturan > MikroTik (aksi jaringan)** | Saklar dry-run **menyala** (bawaan aman). Jangan dimatikan selama UAT | [ ] Lulus [ ] Gagal | |
| C6 | Buka **Pengaturan > OLT ZTE (provisioning & aksi ONU)** | Saklar dry-run **menyala** | [ ] Lulus [ ] Gagal | |
| C7 | Buka **Pengaturan > WhatsApp (WAHA)** | Kirim otomatis **mati** (mode manual) | [ ] Lulus [ ] Gagal | |
| C8 | Masuk sebagai kasir (akun uji) lalu coba buka **Pengaturan** | Kasir tidak bisa mengubah pengaturan (hanya owner/super admin; admin hanya cara pembayaran) | [ ] Lulus [ ] Gagal | |

## D. Perangkat dan mode live (hanya melihat, jangan menyalakan)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| D1 | Buka **Router MikroTik** | Router terdaftar; kolom TLS dan sidik jari tampil; password tidak pernah tampil (hanya penanda "terisi") | [ ] Lulus [ ] Gagal | |
| D2 | Klik **Tes koneksi** pada satu router (hanya bila sudah disetujui pada [cutover.md](../cutover.md) bagian 6) | Hasil identitas dan versi router tampil; tidak ada perubahan di router | [ ] Lulus [ ] Gagal | |
| D3 | Buka detail router; lihat sakelar **mode live** | Sakelar mati. Sebagai admin (bukan owner) sakelar tidak bisa dinyalakan | [ ] Lulus [ ] Gagal | |
| D4 | Buka **Provisioning ONU** | Daftar OLT tampil dengan mode live mati; tombol **Aktifkan live** hanya ada untuk owner/super admin | [ ] Lulus [ ] Gagal | |
| D5 | Buka **Rekonsiliasi MikroTik** | Perbandingan secret PPPoE dengan ERP tampil (hanya membaca) | [ ] Lulus [ ] Gagal | |

## E. Pelanggan dan password PPPoE

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| E1 | Buka **Pelanggan**, cari satu pelanggan hasil migrasi, buka profilnya | Profil 360° tampil dengan tab Ringkasan, Layanan, Tagihan, Perangkat, Jaringan, Tiket, Riwayat, Lokasi | [ ] Lulus [ ] Gagal | |
| E2 | Tab **Ringkasan**: lihat NIK | NIK tampil (hanya owner, super admin, admin, kasir) | [ ] Lulus [ ] Gagal | |
| E3 | Tab **Layanan**: klik **Tampilkan password** pada layanan uji | Password tampil; tindakan tercatat di audit log (cek bersama super admin) | [ ] Lulus [ ] Gagal | |
| E3b | **Pengaturan > Password PPPoE**: pastikan "Sudah diisi" (nilai sama dengan password lama pelanggan); buka **Kesiapan Go-Live** | Item "Password PPPoE bersama" Siap tanpa peringatan layanan berbeda; nilai password tidak tampil di mana pun di halaman ini | [ ] Lulus [ ] Gagal | |
| E4 | Masuk sebagai kasir/teknisi lalu buka layanan yang sama | Tombol **Tampilkan password** tidak ada | [ ] Lulus [ ] Gagal | |
| E5 | Pelanggan uji: klik **Isolir sekarang** | Konfirmasi muncul; hasilnya tercatat sebagai **dry-run** di riwayat isolir; router tidak berubah | [ ] Lulus [ ] Gagal | |
| E6 | Pelanggan uji: klik **Buka isolir** | Dry-run tercatat; status layanan kembali aktif di ERP | [ ] Lulus [ ] Gagal | |

## F. Validasi dan keuangan

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| F1 | Buka **Menunggu Validasi** (setelah uji teknisi 05) | WO PSB uji tampil dengan hitungan "Yang akan terjadi saat divalidasi" | [ ] Lulus [ ] Gagal | |
| F2 | Validasi WO PSB uji (**Ya, validasi**) | WO menjadi Tervalidasi lalu Selesai; pelanggan dan layanan terbentuk; fee tercatat; pesan aktivasi masuk antrean **manual** | [ ] Lulus [ ] Gagal | |
| F3 | Buka **Keuangan > Ringkasan** | Saldo per akun dan pendapatan bulan ini tampil | [ ] Lulus [ ] Gagal | |
| F4 | Buka **Keuangan > Fee & Cashback** | Fee PSB hasil F2 tampil sebagai belum dibayar | [ ] Lulus [ ] Gagal | |
| F5 | Buka **Keuangan > Kasbon** | Daftar kasbon tampil; owner bisa membuat kasbon uji | [ ] Lulus [ ] Gagal | |
| F6 | Buka **Keuangan > Laporan** | Laporan keuangan terbuka tanpa galat | [ ] Lulus [ ] Gagal | |
| F7 | Buka **Keuangan > Buku kas**; pilih satu akun | Kepala menampilkan saldo awal periode + masuk − keluar = saldo akhir, dan angkanya cocok; tombol filter **Perlu dicek** hanya menampilkan baris berlabel Perlu dicek | [ ] Lulus [ ] Gagal | |

## G. Laporan

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| G1 | Buka **Laporan**; pilih Pendapatan, Piutang & umur tunggakan, Pelanggan, Operasional, Keuangan, Inventaris satu per satu | Semua laporan terbuka; angka masuk akal dibanding Dashboard | [ ] Lulus [ ] Gagal | |
| G2 | Ekspor satu laporan ke CSV dan XLSX | Berkas terunduh dan terbuka di spreadsheet; ekspor tercatat di audit log | [ ] Lulus [ ] Gagal | |
| G3 | Bandingkan total pembayaran satu bulan dengan spreadsheet lama (bila sudah migrasi `payments`) | Selisih nol atau terjelaskan ([parallel-run.md](../parallel-run.md)) | [ ] Lulus [ ] Gagal | |
| G4 | Di **Laporan**, gulir ke tabel terbawah lalu ubah **Dari bulan** | Bilah filter tetap terlihat di atas; tabel memuat ulang; baris total ada di bawah tiap tabel | [ ] Lulus [ ] Gagal | |
| G5 | Cetak satu laporan dari peramban (Ctrl+P) | Pratinjau cetak berisi judul, kalimat periode, angka ringkas, dan tabel; filter dan tombol tidak ikut | [ ] Lulus [ ] Gagal | |

## H. Pegawai, server, dan fitur lain

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| H1 | Buka **Pegawai & Akses**; buat akun uji dengan peran Teknisi | Akun dibuat; email duplikat ditolak | [ ] Lulus [ ] Gagal | |
| H2 | Nonaktifkan akun uji tersebut lalu coba masuk dengannya | Masuk ditolak ("Akun pegawai dinonaktifkan") | [ ] Lulus [ ] Gagal | |
| H3 | Buka **Status Server** | Kartu Backup malam, Uji restore mingguan, dan Reboot tampil; backup terakhir sukses < 36 jam | [ ] Lulus [ ] Gagal | |
| H4 | Buka **Template Pesan**; ubah satu template lalu **Kembalikan ke bawaan** | Perubahan tersimpan lalu kembali ke bawaan; pratinjau memakai data contoh | [ ] Lulus [ ] Gagal | |
| H5 | Buka **Pembayaran Online** di Keuangan | Bila penyedia = tidak ada: tampil kosong tanpa galat (fitur opsional) | [ ] Lulus [ ] Gagal | |

## I. Inventaris

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| I1 | Buka **Inventaris > Barang**; tekan filter **Hanya stok menipis** | Hanya barang berstatus Menipis atau Habis tampil; **Hapus filter** mengembalikan semua | [ ] Lulus [ ] Gagal | |
| I2 | Buka **Inventaris > Aset ONT**; klik kode aset satu ONT | Detail ONT terbuka dan alamat halaman memuat `onu=`; tombol Kembali peramban menutup detail | [ ] Lulus [ ] Gagal | |
| I3 | Buka **Inventaris > RAB / Pembelian**; buat RAB uji di atas batas persetujuan admin lalu **Ajukan** (sebagai admin) | Detail RAB menampilkan "Menunggu persetujuan" dengan alasannya; tombol **Setujui** tidak ada untuk admin, ada untuk owner | [ ] Lulus [ ] Gagal | |

## Hasil

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________  Persetujuan pemilik untuk lanjut ke cutover: [ ] Ya [ ] Belum
