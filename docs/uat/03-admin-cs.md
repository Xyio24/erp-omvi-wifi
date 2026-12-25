# UAT 03: Admin / CS

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran Admin)

Admin/CS memegang pekerjaan harian terbanyak: lead dan PSB, pelanggan, penagihan, tiket, Inbox WhatsApp, dan membantu kasir.
Aturan keselamatan di [README.md](README.md): isolir dan aksi OLT tetap dry-run, WhatsApp tetap manual.

Tanda: `[ ] Lulus` / `[ ] Gagal`.

## A. Lead dan PSB

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Buka **Lead & Sales** > **Tambah lead**; isi nama "UJI Calon Satu", nomor HP penguji, alamat, titik rumah (klik peta atau tempel koordinat), paket; **Simpan lead** | Lead berstatus **Baru** muncul di daftar; sumber = Admin / CS | [ ] Lulus [ ] Gagal | |
| A2 | Isi koordinat dengan format campur (mis. dengan koma desimal atau urutan lintang/bujur terbalik) | Koordinat dinormalisasi atau ditolak dengan pesan jelas; tidak tersimpan salah | [ ] Lulus [ ] Gagal | |
| A3 | Buka detail lead; klik **Cek coverage** | ODP terdekat dengan port kosong tampil dengan jarak garis lurus; pesan "Ter-cover." atau "Belum ter-cover." | [ ] Lulus [ ] Gagal | |
| A4 | Cari lead dengan kotak **Cari lead** (nama, alamat, atau no. WA), tombol status, dan filter **Sumber** / **Sales**; ganti tampilan **Papan** / **Daftar** | Hasil sesuai filter; tombol status yang aktif terlihat tertekan; di HP bawaan **Daftar** dan filter dibuka lewat tombol **Filter** | [ ] Lulus [ ] Gagal | |
| A5 | Ubah status lead ke **Dijadwalkan** (lewat konversi, A6) | Status berubah; status **Jadi pelanggan** tidak bisa dipilih manual (hanya otomatis dari WO PSB) | [ ] Lulus [ ] Gagal | |
| A6 | Dari lead, buka **Konversi ke WO PSB**; pilih **Paket**, **Tanggal pasang**, **Teknisi**, catatan; konfirmasi | WO PSB dibuat berstatus **Ditugaskan** (atau Draf bila belum ada teknisi); lead berstatus **Dijadwalkan**; nomor WO berformat WO-PSB-YYMM-NNNN | [ ] Lulus [ ] Gagal | |
| A7 | Buka **Work Order** > detail WO PSB; lihat bagian **Pesan ke grup teknisi** | Pesan dispatch tampil untuk disalin/dikirim manual ke grup teknisi | [ ] Lulus [ ] Gagal | |
| A8 | Hapus lead uji berstatus Baru lainnya | Dihapus; lead yang sudah Dijadwalkan/Jadi pelanggan tidak bisa dihapus | [ ] Lulus [ ] Gagal | |

## B. Work order dan validasi

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | **Work Order** > **Buat WO**; pilih jenis **Gangguan** untuk pelanggan uji; isi judul, prioritas, tanggal jadwal | WO gangguan dibuat (WO-GGN-...) | [ ] Lulus [ ] Gagal | |
| B2 | Klik **Tugaskan teknisi** lalu pilih dua teknisi uji | Status **Ditugaskan**; teknisi melihatnya di **Tugas Saya** / Aplikasi Teknisi | [ ] Lulus [ ] Gagal | |
| B3 | Setelah teknisi mengirim hasil, buka **Menunggu Validasi** | WO tampil; admin dapat membaca hasilnya | [ ] Lulus [ ] Gagal | |
| B4 | Coba memvalidasi sebagai admin | Bawaan: admin boleh memvalidasi. Bila owner mencabut hak admin di "Role validator", tombol validasi tidak ada atau ditolak | [ ] Lulus [ ] Gagal | |
| B5 | **Aksi lain** > **Kembalikan untuk revisi** dengan alasan | Status kembali ke Dikerjakan | [ ] Lulus [ ] Gagal | |
| B6 | **Aksi lain** > **Batalkan work order** uji dengan alasan | Status **Dibatalkan**; stok material tidak berubah | [ ] Lulus [ ] Gagal | |
| B7 | Buka detail WO gangguan pelanggan uji (punya ODP dan port) | Di bawah judul tampil jalur serat **ODP 1:8** lalu **Port** (RK bila tercatat), hop terakhir digarisbawahi | [ ] Lulus [ ] Gagal | |
| B8 | Di panel validasi WO PSB, baca bagian **Router MikroTik (setelah simpan)** | Penanda **Simulasi: Router** (router tidak diubah) selama mode live router mati; setelah validasi, jendela **Work order tervalidasi** menulis **Aksi router diantrekan** dengan penanda yang sama | [ ] Lulus [ ] Gagal | |

## C. Pelanggan

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | **Pelanggan**: cari dengan ID, nama, nomor HP, dan username PPPoE | Pencarian menemukan pelanggan di semua cara | [ ] Lulus [ ] Gagal | |
| C2 | **Tambah pelanggan** manual (pelanggan uji) dengan ODP dan port | Pelanggan dibuat; ID mengikuti format pengaturan; port ODP yang dipakai tidak bisa dipakai pelanggan lain | [ ] Lulus [ ] Gagal | |
| C3 | Ubah data pelanggan (nama, alamat, lokasi) | Tersimpan; tercatat di tab **Riwayat** | [ ] Lulus [ ] Gagal | |
| C4 | Tab **Layanan**: **Ganti paket** pelanggan uji | Paket berubah; tagihan berikutnya memakai harga baru | [ ] Lulus [ ] Gagal | |
| C5 | Tab **Perangkat**: lihat ONU terpasang | SN dan model tampil; kredensial superadmin ONT tidak tampil kecuali hak akses sesuai | [ ] Lulus [ ] Gagal | |
| C6 | Tab **Lokasi** | Titik pelanggan tampil di peta; ubah titik dan simpan | [ ] Lulus [ ] Gagal | |
| C7 | Tab **Tiket** | Tiket pelanggan ini tampil; tombol **Tiket baru** tersedia | [ ] Lulus [ ] Gagal | |

## D. Penagihan dan isolir (dry-run)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| D1 | Buka **Penagihan** | Tab/kartu **Kandidat isolir**, **Reminder hari ini**, **Kandidat cabut**, dan **Riwayat job** tampil; **Mode isolir** = isolir hanya lewat tombol di ERP | [ ] Lulus [ ] Gagal | |
| D2 | Pada kandidat isolir uji, klik **Tunda isolir**; isi tanggal dan alasan | Layanan berstatus ditunda sampai tanggal itu; hilang dari kandidat | [ ] Lulus [ ] Gagal | |
| D3 | Batalkan penundaan | Layanan kembali menjadi kandidat | [ ] Lulus [ ] Gagal | |
| D4 | Dari profil pelanggan uji, klik **Isolir sekarang** | Konfirmasi; riwayat isolir mencatat **dry-run**; router tidak diubah; status ERP = isolir | [ ] Lulus [ ] Gagal | |
| D5 | Buka halaman publik `/isolir` dan `/cek-tagihan` (di jendela tanpa login) | Halaman tampil tanpa login; cek tagihan memerlukan ID pelanggan + 4 digit terakhir HP; data pelanggan disamarkan; cara pembayaran sesuai pengaturan | [ ] Lulus [ ] Gagal | |
| D6 | Catat pembayaran pelanggan uji (lihat [04-kasir.md](04-kasir.md)) lalu cek lagi profilnya | Status kembali aktif; **Buka isolir** otomatis diantrekan (dry-run) | [ ] Lulus [ ] Gagal | |
| D7 | **Jalankan job sekarang** (Penagihan) | Job berjalan sekali; **Riwayat job** bertambah; tidak ada isolir/pesan ganda bila diulang | [ ] Lulus [ ] Gagal | |
| D8 | Lihat **Reminder hari ini**; tandai satu pesan **Ditandai terkirim** | Pesan masuk antrean manual; tidak terkirim otomatis | [ ] Lulus [ ] Gagal | |

## E. Tiket

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| E1 | **Tiket** > **Tiket baru**: pelanggan uji, saluran **Telepon**, kategori **Internet mati**, prioritas **Tinggi**, subjek, keterangan | Tiket **Baru** dibuat dengan nomor; target selesai (SLA) terhitung sesuai prioritas | [ ] Lulus [ ] Gagal | |
| E2 | Centang **Antrekan pesan konfirmasi ke pelanggan (WhatsApp)** saat membuat tiket | Pesan masuk Pesan WhatsApp sebagai manual | [ ] Lulus [ ] Gagal | |
| E3 | Detail tiket: **Mulai proses**, tambah **Komentar** (jenis Internal) | Status **Diproses**; komentar internal tidak tampil ke pelanggan di portal | [ ] Lulus [ ] Gagal | |
| E4 | **Buat WO gangguan** dari tiket | WO gangguan terhubung ke tiket; teknisi ditugaskan | [ ] Lulus [ ] Gagal | |
| E5 | **Selesaikan** tiket dengan catatan penyelesaian (internal) dan hasil penanganan untuk pelanggan | Status **Selesai**; pesan tiket selesai masuk antrean manual | [ ] Lulus [ ] Gagal | |
| E6 | **Buka tiket lagi** dalam batas hari yang diizinkan | Tiket kembali aktif; SLA dihitung ulang | [ ] Lulus [ ] Gagal | |
| E7 | Filter **Terlambat saja** dan **Tiket saya** | Daftar sesuai filter | [ ] Lulus [ ] Gagal | |

## F. Inbox WhatsApp (mode manual)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| F1 | Buka **Inbox WhatsApp**. Dari ponsel penguji, kirim pesan ke nomor WAHA (hanya bila WAHA sudah dipasang untuk UAT) | Percakapan muncul dengan lencana belum dibaca; pelanggan tertaut otomatis bila nomor cocok | [ ] Lulus [ ] Gagal | |
| F2 | Bila nomor tidak dikenal: **Tautkan ke pelanggan** | Percakapan tertaut ke pelanggan uji | [ ] Lulus [ ] Gagal | |
| F3 | **Buat tiket dari pesan** | Tiket dibuat dengan saluran WhatsApp, terhubung ke percakapan | [ ] Lulus [ ] Gagal | |
| F4 | Tulis balasan dan kirim | Balasan **Menunggu dikirim manual** (mode manual) atau terkirim bila otomatis diaktifkan; **Ditandai terkirim** setelah dikirim manual | [ ] Lulus [ ] Gagal | |
| F5 | **Tandai selesai** lalu **Buka lagi** | Status percakapan berubah dengan benar | [ ] Lulus [ ] Gagal | |
| F6 | Pastikan balasan otomatis kata kunci **mati** | Tidak ada balasan otomatis terkirim (fitur opsional, bawaan mati) | [ ] Lulus [ ] Gagal | |

## G. Portal pelanggan (bila diaktifkan; opsional)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| G1 | Di profil pelanggan uji, **Buat link login portal** | Tautan sekali pakai dibuat dan bisa disalin | [ ] Lulus [ ] Gagal | |
| G2 | Buka tautan di jendela tanpa login | Portal menampilkan tagihan, layanan, dan tiket pelanggan; nomor HP disamarkan; NIK tidak tampil | [ ] Lulus [ ] Gagal | |
| G3 | Di portal, buat tiket dan balas tiket | Tiket muncul di **Tiket** dengan saluran Portal pelanggan | [ ] Lulus [ ] Gagal | |
| G4 | Bila portal nonaktif | Halaman `/portal` menampilkan 404 | [ ] Lulus [ ] Gagal | |

## H. Voucher hotspot (bila dipakai; opsional)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| H1 | **Voucher Hotspot** > **Profil & harga**: buat profil uji (router, nama profil MikroTik, harga) | Profil tersimpan | [ ] Lulus [ ] Gagal | |
| H2 | Tab **Batch**: **Buat batch voucher** jumlah kecil (mis. 5) | Voucher dibuat dengan status menunggu ditarik ke router; aksi router dry-run | [ ] Lulus [ ] Gagal | |
| H3 | Tab **Voucher** > **Jual voucher** satu kode | Penjualan tercatat di **Penjualan** dan masuk ke akun kas yang dipilih | [ ] Lulus [ ] Gagal | |
| H4 | Cetak kartu voucher | Layout kartu benar; kode terbaca; QR muncul bila URL login diisi | [ ] Lulus [ ] Gagal | |
| H5 | **Batalkan penjualan** dengan alasan | Penjualan dibatalkan; kas dikoreksi | [ ] Lulus [ ] Gagal | |

## I. Template, laporan, dan hak akses

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| I1 | **Template Pesan**: ubah teks satu template lalu pratinjau | Variabel terisi data contoh; admin boleh mengubah | [ ] Lulus [ ] Gagal | |
| I2 | **Laporan**: buka Pendapatan, Piutang & umur tunggakan, Pelanggan, Operasional | Terbuka; Keuangan memuat saldo kas (admin boleh) | [ ] Lulus [ ] Gagal | |
| I3 | Admin membuka **Pengaturan** | Hanya kartu **Cara pembayaran (halaman publik)** yang bisa diubah; kartu lain hanya baca | [ ] Lulus [ ] Gagal | |
| I4 | Admin membuka **Pegawai & Akses** | Boleh membuat dan mengubah pegawai/akun | [ ] Lulus [ ] Gagal | |
| I5 | Admin membuka **Kesiapan Go-Live** | Halaman terbuka (hanya baca) | [ ] Lulus [ ] Gagal | |
| I6 | Admin mencoba menyalakan mode live router atau mengubah dry-run MikroTik | Ditolak (khusus owner/super admin) | [ ] Lulus [ ] Gagal | |

## Hasil

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________
