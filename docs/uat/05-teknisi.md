# UAT 05: Teknisi

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran Teknisi)  HP: ______________

Teknisi memakai **Aplikasi Teknisi (HP)** (`/teknisi`): bisa dipakai di lapangan dengan sinyal buruk, isian tersimpan sebagai draf
di HP dan dikirim ulang otomatis. Panduan teknis: [../pwa-teknisi.md](../pwa-teknisi.md). Aturan keselamatan di [README.md](README.md).

Siapkan sebelum mulai: admin sudah membuat dan menugaskan **WO PSB uji** dan **WO gangguan uji** kepada akun ini
(lihat [03-admin-cs.md](03-admin-cs.md) bagian A dan B). Uji dengan HP sungguhan, bukan hanya komputer.

Tanda: `[ ] Lulus` / `[ ] Gagal`.

## A. Masuk dan memasang aplikasi

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Buka alamat ERP di browser HP lalu masuk | Masuk berhasil; menu **Tugas Saya** dan **Aplikasi Teknisi (HP)** ada | [ ] Lulus [ ] Gagal | |
| A2 | Buka **Aplikasi Teknisi (HP)**; pasang ke layar utama (Tambah ke layar utama / Instal) | Ikon aplikasi muncul; dibuka tanpa bilah alamat | [ ] Lulus [ ] Gagal | |
| A3 | Buka tab **Tugas Saya** | Hanya WO yang ditugaskan ke akun ini tampil; WO teknisi lain tidak terlihat | [ ] Lulus [ ] Gagal | |
| A4 | Coba buka menu **Kasir**, **Penagihan**, **Pengaturan** | Tidak ada di menu / ditolak | [ ] Lulus [ ] Gagal | |

## B. Mengerjakan WO PSB

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | Ketuk WO PSB uji | Detail tampil: pelanggan, **Lokasi**, **Layanan & jaringan** (ODP/port, paket) | [ ] Lulus [ ] Gagal | |
| B2 | Ketuk **Lokasi** | Peta/koordinat terbuka; tautan navigasi bekerja | [ ] Lulus [ ] Gagal | |
| B3 | Ketuk **Mulai dikerjakan** | Status berubah **Dikerjakan**; waktu mulai tercatat | [ ] Lulus [ ] Gagal | |
| B4 | Ketuk **Isi hasil kerja**; isi langkah demi langkah (**Lanjut**) | Isian wajib ditandai; tidak bisa lanjut dengan isian salah ("Perbaiki isian yang salah.") | [ ] Lulus [ ] Gagal | |
| B5 | Isi **SN ONT**; coba pindai dengan kamera (bila ada) atau ketik manual | SN valid diterima (contoh bentuk ZTEG00000001); SN salah format ditolak | [ ] Lulus [ ] Gagal | |
| B6 | Isi **Redaman RX ONU (dBm)** dan **Redaman port ODP (dBm)** | Nilai di luar kisaran ditolak; format desimal koma/titik diterima | [ ] Lulus [ ] Gagal | |
| B7 | Isi **Panjang kabel drop (m)**, **Material yang dipakai** | Material diambil dari daftar inventaris; jumlah tersimpan. Stok tidak pernah menjadi negatif: bila stok kurang, validasi menolak dengan pesan jelas (dicek admin di [02-super-admin.md](02-super-admin.md)) | [ ] Lulus [ ] Gagal | |
| B8 | Ambil foto: **Foto rumah**, **Foto modem / ONT**, **Foto speedtest** | Foto ter-unggah (atau menunggu terkirim); pratinjau tampil | [ ] Lulus [ ] Gagal | |
| B9 | Ketuk **Simpan ke server** di tengah pengisian | "Disimpan ke server"; buka ulang: isian tetap ada | [ ] Lulus [ ] Gagal | |
| B10 | Ketuk **Periksa & kirim** lalu **Kirim hasil** | "Hasil kerja dikirim"; status WO **Menunggu validasi** | [ ] Lulus [ ] Gagal | |
| B11 | Coba kirim ulang WO yang sama | Tidak ada hasil ganda; pesan jelas bahwa WO tidak bisa dikirim saat ini | [ ] Lulus [ ] Gagal | |

## C. Tanpa sinyal (uji offline)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | Buka WO gangguan uji saat masih ada sinyal (agar data termuat), lalu nyalakan **mode pesawat** | Aplikasi tetap terbuka; muncul pesan "Menampilkan data terakhir yang tersimpan di HP." | [ ] Lulus [ ] Gagal | |
| C2 | Isi hasil kerja sampai selesai dan ketuk **Kirim hasil** | Hasil masuk **Antrean** (Draf di HP / "Menunggu dikirim"); tidak ada galat membingungkan | [ ] Lulus [ ] Gagal | |
| C3 | Tutup aplikasi sepenuhnya lalu buka lagi (masih offline) | Draf dan antrean masih ada | [ ] Lulus [ ] Gagal | |
| C4 | Matikan mode pesawat | Antrean terkirim otomatis; "Semua sudah terkirim" | [ ] Lulus [ ] Gagal | |
| C5 | Cek di ERP (sebagai admin) WO gangguan itu | Hasil tercatat **satu kali** (tidak ganda walau pengiriman diulang) | [ ] Lulus [ ] Gagal | |
| C6 | Foto yang diambil offline | Terunggah setelah sinyal kembali | [ ] Lulus [ ] Gagal | |
| C7 | Sesi habis saat offline (uji dengan keluar dari akun lain atau tunggu): ketuk kirim | Pesan "Sesi habis. Masuk lagi untuk mengirim."; draf tidak hilang | [ ] Lulus [ ] Gagal | |

## D. Revisi dan keamanan

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| D1 | Admin mengembalikan WO untuk revisi (lihat [02-super-admin.md](02-super-admin.md) A9) | WO ditandai **Perlu revisi** dengan alasan; bisa diisi ulang dan dikirim lagi | [ ] Lulus [ ] Gagal | |
| D2 | Buka tab **Akun** di aplikasi lalu **Keluar** bila masih ada antrean belum terkirim | Ada peringatan bahwa data belum terkirim akan hilang bila keluar | [ ] Lulus [ ] Gagal | |
| D3 | Masuk dengan akun teknisi lain di HP yang sama | Draf teknisi pertama tidak terlihat oleh teknisi kedua (draf terikat pemilik) | [ ] Lulus [ ] Gagal | |
| D4 | Buka profil pelanggan (dari WO) | Tidak ada NIK, tombol tampilkan password, atau tagihan | [ ] Lulus [ ] Gagal | |

## E. Gangguan dan pekerjaan lain

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| E1 | Kerjakan WO gangguan uji: isi **Penyebab gangguan**, **Tindakan perbaikan**, **Redaman setelah perbaikan (dBm)**, **Foto perbaikan** | Terkirim; tiket terkait (bila ada) ikut berubah setelah validasi | [ ] Lulus [ ] Gagal | |
| E2 | WO **Bangun RK** / **Bangun ODP** (bila ada): isi **Titik lokasi terpasang** | Koordinat tersimpan; formulir sesuai jenis WO | [ ] Lulus [ ] Gagal | |
| E3 | WO **Cabut layanan**: isi **ONT dikembalikan**, **SN ONT yang dikembalikan**, **Foto pencabutan** | Terkirim; ONU berstatus kembali ke stok setelah validasi | [ ] Lulus [ ] Gagal | |

## Hasil

Perangkat uji: merek/model HP ______________  Android/iOS ______  Browser ______________

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________
