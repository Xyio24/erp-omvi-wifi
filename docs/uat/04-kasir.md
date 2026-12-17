# UAT 04: Kasir

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran Kasir)

Kasir mencatat pembayaran, mengelola setoran harian, dan membantu penagihan. Kasir **tidak** melihat laba, saldo kas, atau menu pengaturan,
dan tidak boleh void pembayaran. Aturan keselamatan di [README.md](README.md): jangan mengirim WhatsApp ke pelanggan sungguhan; buka isolir hanya dry-run.

Tanda: `[ ] Lulus` / `[ ] Gagal`. Pakai pelanggan uji ("UJI ...") yang disiapkan admin.

## A. Menerima pembayaran tunai

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Masuk, buka **Kasir** | Kotak **Cari pelanggan** tampil; menu kasir terbatas (tidak ada Pengaturan, Pegawai) | [ ] Lulus [ ] Gagal | |
| A2 | Cari pelanggan uji dengan **ID**, lalu dengan **nama**, **nomor HP**, dan **username PPPoE** | Pelanggan ditemukan di keempat cara; pelanggan fiktif yang salah ketik menampilkan "Pelanggan tidak ditemukan" | [ ] Lulus [ ] Gagal | |
| A3 | Pilih pelanggan; baca ringkasan layanan | Paket, jatuh tempo, status, dan total tagihan benar | [ ] Lulus [ ] Gagal | |
| A4 | Atur **Jumlah periode** = 1, **Metode bayar** = **Tunai**, **Masuk ke kas** = akun tunai; klik **Bayar** | Konfirmasi total; setelah **Konfirmasi pembayaran**: "Pembayaran berhasil" dan nomor kuitansi tampil | [ ] Lulus [ ] Gagal | |
| A5 | Cek **Jatuh tempo baru** | Bertambah tepat satu siklus (sesuai pengaturan siklus tagihan) dari jatuh tempo lama | [ ] Lulus [ ] Gagal | |
| A6 | Klik tombol bayar dua kali berturut-turut dengan cepat (atau tekan Enter dua kali) | Hanya **satu** pembayaran tercatat ("Pembayaran sudah tercatat" untuk percobaan kedua) | [ ] Lulus [ ] Gagal | |
| A7 | Cetak kuitansi | Kuitansi terbuka dan dapat dicetak (thermal 58 mm / A5 sesuai pilihan); nama, alamat, dan logo perusahaan tampil bila sudah diisi di Pengaturan > Perusahaan | [ ] Lulus [ ] Gagal | |
| A8 | Klik **Konfirmasi WhatsApp** / lihat pesan konfirmasi | Pesan **KONFIRMASI_BAYAR** masuk antrean manual; tidak terkirim otomatis | [ ] Lulus [ ] Gagal | |

## B. Transfer dan bukti

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | Bayar 2 periode dengan metode **Transfer**; pilih **Rekening tujuan** | Pilihan rekening hanya akun bank/e-wallet aktif | [ ] Lulus [ ] Gagal | |
| B2 | Unggah **Bukti transfer** (gambar kecil) lalu isi **Tanggal bukti transfer** | Bukti tersimpan; tanggal setelah hari ini ditolak ("Tidak boleh setelah hari ini") | [ ] Lulus [ ] Gagal | |
| B3 | Jatuh tempo baru | Maju 2 siklus | [ ] Lulus [ ] Gagal | |
| B4 | Pada layanan isolir uji: bayar | Pesan "Layanan isolir: masa aktif dihitung ulang dari hari ini" tampil; setelah bayar status aktif dan buka isolir diantrekan (dry-run) | [ ] Lulus [ ] Gagal | |
| B5 | Pelanggan dengan jatuh tempo lama yang sudah lewat | Pesan "Jatuh tempo lama sudah lewat: masa aktif dihitung dari hari ini" | [ ] Lulus [ ] Gagal | |

## C. Pembatasan kasir

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | Cari **Nominal manual (admin)** pada form bayar | Kolom nominal manual tidak tersedia untuk kasir (hanya admin, dengan alasan) | [ ] Lulus [ ] Gagal | |
| C2 | Buka **Riwayat pembayaran**; cari tombol **Void** | Kasir tidak bisa membatalkan pembayaran; hanya admin | [ ] Lulus [ ] Gagal | |
| C3 | Buka **Dashboard**, lalu **Keuangan** | Dashboard menampilkan pendapatan tetapi tidak laba dan saldo kas; di Keuangan tab **Fee & Cashback** dan **Kasbon** tidak ada untuk kasir | [ ] Lulus [ ] Gagal | |
| C4 | Buka profil pelanggan > **Ringkasan** | NIK tampil (kasir termasuk yang boleh); tombol **Tampilkan password** tidak ada | [ ] Lulus [ ] Gagal | |
| C5 | Buka **Laporan** | Kasir melihat laporan pendapatan/piutang tetapi tidak bagian saldo kas, laba, dan nilai stok | [ ] Lulus [ ] Gagal | |

## D. Riwayat dan setoran harian

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| D1 | Buka **Riwayat pembayaran**; cari berdasarkan tanggal dan pelanggan | Pembayaran A4 dan B1 tampil dengan nomor kuitansi | [ ] Lulus [ ] Gagal | |
| D2 | Buka **Setoran kasir** (hari ini) | Total per kasir, per metode, dan per akun kas; **uang tunai yang harus disetor** sama dengan jumlah pembayaran tunai kasir ini | [ ] Lulus [ ] Gagal | |
| D3 | Admin membatalkan (void) pembayaran tunai uji; muat ulang **Setoran kasir** | Pembayaran dibatalkan tidak ikut disetor; total berkurang | [ ] Lulus [ ] Gagal | |
| D4 | Cetak rekap setoran | Judul "Setoran kasir <tanggal>" dan angka tercetak | [ ] Lulus [ ] Gagal | |

## E. Penagihan dan reminder (peran kasir boleh melihat)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| E1 | Buka **Penagihan** | Kandidat isolir, reminder hari ini, dan riwayat job tampil (kasir boleh lihat; tidak boleh menjalankan job) | [ ] Lulus [ ] Gagal | |
| E2 | Tandai satu reminder **Ditandai terkirim** | Status pesan berubah | [ ] Lulus [ ] Gagal | |
| E3 | Cari tombol **Jalankan job sekarang** | Tidak tersedia untuk kasir (khusus admin/owner) | [ ] Lulus [ ] Gagal | |

## F. Voucher hotspot (bila dipakai)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| F1 | **Voucher Hotspot** > **Voucher**: **Jual voucher** satu kode | Penjualan tercatat; uang masuk ke akun kas yang dipilih | [ ] Lulus [ ] Gagal | |
| F2 | Cari tab **Profil & harga** | Tidak tersedia untuk kasir (khusus pengelola) | [ ] Lulus [ ] Gagal | |

## Hasil

Total tunai uji yang diterima: Rp ____________   Total transfer uji: Rp ____________   Cocok dengan **Setoran kasir**: [ ] Ya [ ] Tidak

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________
