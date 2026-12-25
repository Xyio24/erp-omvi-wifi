# UAT: uji penerimaan pengguna OMVI ERP

Daftar uji ini dipakai sebelum go-live: setiap peran menjalankan pekerjaan hariannya di ERP dan menandai hasilnya.
Satu berkas per peran; tiap berkas berisi langkah, hasil yang diharapkan, kolom lulus/gagal, dan catatan.

| Berkas | Peran | Penguji yang disarankan |
|---|---|---|
| [01-owner.md](01-owner.md) | Owner | Pemilik |
| [02-super-admin.md](02-super-admin.md) | Super Admin | Orang kepercayaan pemilik (validator WO, pengelola pengaturan) |
| [03-admin-cs.md](03-admin-cs.md) | Admin / CS | Admin kantor / customer service |
| [04-kasir.md](04-kasir.md) | Kasir | Kasir |
| [05-teknisi.md](05-teknisi.md) | Teknisi | Dua teknisi (satu dengan HP Android, satu dengan HP lain bila ada) |
| [06-noc.md](06-noc.md) | NOC | Petugas NOC |
| [07-sales.md](07-sales.md) | Sales / AE | Satu sales |

## Aturan keselamatan (wajib dibaca penguji)

1. **Jangan menyentuh perangkat sungguhan.** Selama UAT semua aksi router (isolir, buka isolir, sinkron password) dan aksi OLT
   (provisioning, reboot ONU, ganti WiFi) harus tetap **dry-run**: saklar global `mikrotik.dryRun` dan `zte.dryRun` menyala
   (di **Pengaturan > Jaringan & pengaman > Saklar perangkat live** terbaca **Router TIDAK diubah** dan **OLT TIDAK diubah**),
   dan tidak ada router/OLT yang diberi mode live. Hasil dry-run tampil dengan label **Simulasi** di riwayat isolir dan riwayat aksi OLT.
   Uji live per perangkat dilakukan terpisah di [../cutover.md](../cutover.md) bagian 7, bukan di UAT ini.
2. **Jangan mengirim WhatsApp ke pelanggan sungguhan.** Mode kirim WhatsApp tetap **manual** (menu Pesan WhatsApp). Pesan
   hanya boleh disalin atau dibuka lewat wa.me ke nomor milik penguji sendiri. Jangan menyalakan kirim otomatis selama UAT.
3. **Pakai data uji.** Buat pelanggan, lead, dan WO dengan nama diawali `UJI` (mis. "UJI Pelanggan Satu"), nomor HP milik penguji,
   dan ODP/port yang disepakati. Jangan memakai data pelanggan asli untuk uji yang mengubah data (bayar, isolir, tutup WO).
4. **Satu lingkungan.** Idealnya UAT dijalankan di salinan database produksi (restore dari backup ke server uji) atau di server
   produksi sebelum migrasi pembayaran/kas (`payments`, `cash`, `stock`) diterapkan. Bila dijalankan di produksi yang sudah berisi
   data keuangan asli, bersihkan sesudahnya (lihat "Membersihkan data uji" di bawah) dan catat di kolom catatan.
5. **Catat bukti.** Untuk setiap uji yang gagal, tulis di kolom catatan: waktu, akun yang dipakai, apa yang diklik, pesan yang tampil,
   dan tangkapan layar bila bisa. Jangan menulis kata sandi, nomor rekening, atau data pelanggan asli di catatan.

## Prasyarat sebelum UAT

- Halaman **Kesiapan Go-Live** (menu Sistem, untuk owner/super admin/admin) sudah dibuka dan tidak ada pemeriksaan wajib yang
  salah karena kekeliruan konfigurasi (item "Belum" untuk mode live router/OLT memang sengaja menunggu cutover).
- Akun uji untuk tiap peran sudah dibuat di **Pegawai & Akses** (satu akun per peran; teknisi minimal dua).
- Minimal satu area, RK, dan ODP dengan port kosong ada di **Topologi FTTH** (hasil migrasi topologi atau data uji).
- Satu paket aktif dengan nama profil MikroTik terisi.
- Satu akun kas aktif (Tunai) dan satu rekening bank/e-wallet di **Keuangan**.
- Nomor WhatsApp admin dan cara pembayaran sudah diisi di **Pengaturan**.

## Cara memakai daftar

- Kerjakan berurutan dari atas; beberapa uji memakai data hasil uji sebelumnya (mis. lead yang dibuat sales dipakai admin).
- Beri tanda pada kolom hasil: `[x] Lulus` atau `[x] Gagal`. Bila tidak berlaku (fitur tidak dipakai di OMVI), tulis "N/A" di catatan.
- Status di aplikasi selalu ditulis dengan kata (mis. **Aktif**, **Gagal**, **Simulasi**) dan tanda bentuk; cocokkan labelnya, jangan hanya warnanya.
- Uji **negatif** (ditolak/disembunyikan) sama pentingnya dengan uji positif: ia membuktikan hak akses peran bekerja.
- Hasil akhir: tulis ringkasan di bagian "Hasil" tiap berkas (jumlah lulus/gagal, daftar yang gagal). Pemilik menandatangani
  kesiapan setelah semua uji berstatus lulus atau gagal-dengan-solusi-disepakati.

## Alur lintas peran (urutan yang disarankan)

1. **Sales** membuat lead (07) -> **Admin/CS** cek coverage dan konversi ke WO PSB (03).
2. **Admin/CS** menugaskan teknisi -> **Teknisi** mengerjakan dan mengirim hasil dari HP (05).
3. **Super Admin/Owner** memvalidasi WO (01/02): pelanggan, layanan, dan jatuh tempo terbentuk.
4. **Kasir** menerima pembayaran pelanggan uji dan menutup hari dengan setoran (04).
5. **Admin/CS** menangani penagihan, tiket, dan Inbox WhatsApp (03); **NOC** memantau alarm dan provisioning dry-run (06).
6. **Owner** membaca laporan, memeriksa Kesiapan Go-Live, dan menyetujui (01).

## Membersihkan data uji

Data keuangan tidak dihapus, hanya dikoreksi, dan semuanya tercatat di audit log:

- Pembayaran uji: **Kasir > Riwayat pembayaran** lalu **Void** dengan alasan "UAT" (hanya admin, owner, dan super admin yang boleh void; kasir tidak).
- Setoran kasir uji: koreksi lewat **Keuangan > Buku Kas** (baris pembalik).
- WO uji yang belum selesai: batalkan dari detail WO. Pelanggan uji: ubah status layanan menjadi berhenti lewat WO "Cabut layanan"
  atau biarkan dengan nama "UJI ..." dan filter dari laporan.
- Pesan uji di **Pesan WhatsApp** boleh dibiarkan (tidak terkirim); tandai selesai agar antrean bersih.

Bila UAT dijalankan di salinan database, cukup hapus salinan itu.
