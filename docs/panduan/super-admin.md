# Panduan Super Admin

Untuk peran **Super Admin**. Super admin selalu lolos pemeriksaan peran seperti owner, kecuali memberi atau mencabut peran Owner dan Super Admin (hanya owner). Tugas khasnya: memvalidasi work order, mengelola pengaturan dan akun, serta menjaga kesehatan sistem. Fitur harian lain mengikuti panduan [Admin / CS](admin-cs.md), [Kasir](kasir.md), dan [NOC](noc.md).

## Menu yang tersedia

Semua menu. Yang paling sering dipakai: **Menunggu Validasi**, **Pengaturan**, **Pegawai & Akses**, **Status Server**, **Template Pesan**, dan **Laporan**.

## Memvalidasi work order

Validasi adalah langkah yang membuat hasil kerja teknisi berlaku: aktivasi layanan, pembayaran pertama, pemakaian stok, pencatatan fee, perangkat, dan topologi tersimpan sekaligus, lalu work order ditutup otomatis. Super admin, admin, dan owner boleh memvalidasi (keputusan owner: admin ikut memvalidasi secara bawaan). Hak admin dapat dicabut dengan membuang centang **Izinkan Admin ikut memvalidasi work order** di **Pengaturan > Jaringan & pengaman > Work order**; pengaturan yang sudah tersimpan di server tidak berubah sendiri.

Langkah lengkap ada di [panduan Admin / CS, bagian Memvalidasi work order](admin-cs.md#memvalidasi-work-order). Ringkasnya:

1. **Menunggu Validasi**: pilih work order paling atas (paling lama).
2. Periksa **Hasil kerja**, foto, dan **Kelengkapan hasil**. Bila kurang, **Kembalikan untuk revisi** dengan catatan.
3. Baca **Yang akan terjadi saat divalidasi** dan **Yang menghalangi validasi**.
4. Tekan **Validasi**, konfirmasi, lalu kirim pesan aktivasi ke pelanggan secara manual (**Buka WhatsApp** atau **Salin teks**).

Hal yang khusus diperhatikan super admin:

- Tanggal pemasangan yang dikosongkan memakai tanggal hasil kerja diterima server (WIB), bukan tanggal validasi; bila WO tidak punya waktu kirim, baru dipakai tanggal validasi.
- Pembayaran pertama PSB dengan tanggal pasang lampau dicatat bertanggal pasang (pukul 12:00 WIB), dan jatuh tempo pertama dihitung dari tanggal pasang ditambah satu siklus.
- Bila stok belum dimigrasi, gunakan **Validasi tanpa potong stok** dan tulis alasannya; ini tercatat di audit.
- Pencabutan layanan dengan SN ONT yang berbeda dari yang terpasang tetap bisa divalidasi, tetapi ditandai **Perlu ditinjau**.
- Validasi tidak bisa dibatalkan dari halaman itu. Koreksi dilakukan lewat work order atau tindakan baru.

## Pengaturan

Menu **Pengaturan**: super admin dan owner dapat mengubah semua blok; setiap perubahan tercatat di audit (siapa, kapan, nilai sebelum dan sesudah). Beberapa perubahan meminta konfirmasi karena berdampak ke perangkat.

Halaman dibagi menjadi 8 bagian. Di layar lebar daftar bagian menempel di kiri; di HP pakai pilihan **Lompat ke bagian** di atas. Setiap blok punya bilah simpan sendiri yang hanya muncul bila blok itu diubah ("Perubahan belum disimpan", tombol **Urungkan** dan **Simpan**), dan bagian yang punya perubahan belum disimpan ditandai **Belum disimpan** di daftar bagian. Simpan satu blok tidak ikut menyimpan blok lain.

| Bagian | Blok dan isinya |
|---|---|
| Perusahaan & merek | **Perusahaan**: nama, telepon, rekening, **Alamat perusahaan** (tercetak di kuitansi), **No. WhatsApp admin (untuk SSID hotspot)** (`62812...`). **Logo dan merek**: unggah/ganti/hapus logo (PNG, JPEG, WebP, maksimal 512 KB; hanya owner dan super admin); logo unggahan menggantikan logo prototipe di aplikasi, kuitansi, dan portal. **Format ID pelanggan**: skema ID (bawaan: angka kode ODP ditambah nomor port) |
| Tagihan & isolir | **Siklus tagihan** (lama siklus, bawaan 30 hari); **Isolir** (mode isolir, Manual bawaan; toleransi hari yang menggeser isolir otomatis dan daftar kandidat isolir di mode manual, bawaan 0; nama profil `ISOLIR`; batas masa isolir dalam bulan); **Reminder jatuh tempo** (**Kirim H-...**, bawaan 2 dan 1, dan **Jam kirim** 09:00 WIB); **Job harian penagihan** (aktif atau tidak, jam job isolir, batas kandidat cabut) |
| Paket layanan | **Daftar paket**: nama, kecepatan, harga per siklus, profil MikroTik, aktif/nonaktif (admin juga boleh). Paket nonaktif ditandai **Nonaktif** dan tidak bisa dipilih untuk pelanggan baru |
| Jaringan & pengaman | **MikroTik (aksi jaringan)** (batas perintah tulis per router per menit, bawaan 60); **Provisioning ONU (ZTE C320)** (VLAN PPPoE dan hotspot, profil VLAN dan T-CONT, **Template SSID hotspot**); **Ambang redaman (NOC)**; **Poller NOC** (aktif atau tidak, interval, batas waktu SNMP, batas grafik traffic live); Alarm NOC; **Password PPPoE**; GenieACS; Voucher hotspot; **Cek coverage lead** (radius maksimum ke ODP dan jumlah ODP kandidat); **Work order** (grup teknisi, kirim otomatis saat ditugaskan, siapa boleh memvalidasi); dan **Saklar perangkat live** (lihat di bawah) |
| WhatsApp | **WhatsApp (WAHA)** (**Aktifkan kirim otomatis**: mati selama parallel run, menyala sejak H0; saat dinyalakan, pesan Ditahan yang basi dibatalkan otomatis; jeda minimum dan maksimum, batas per hari); status sambungan WAHA; **Kotak Masuk WhatsApp** (balasan otomatis, jam layanan, kata kunci, retensi); Helpdesk (SLA tiket) |
| Pembayaran | **Cara pembayaran (halaman publik)** (rekening dan e-wallet; admin juga boleh mengubah); **Payment gateway (QRIS / virtual account)**; **Fee & cashback** (fee PSB, fee AE, cashback; bawaan 0) |
| Inventaris | **Persetujuan RAB**: batas persetujuan Admin (rupiah); 0 = hanya owner/super admin yang menyetujui RAB |
| Portal | **Portal pelanggan**: aktif atau tidak, OTP lewat WhatsApp, lapor gangguan, ganti WiFi |

**Saklar perangkat live** ada di bagian akhir **Jaringan & pengaman**, terpisah dari blok lain dan bertepi merah. Tiga saklar (MikroTik, OLT ZTE, GenieACS) masing-masing menulis keadaannya dengan kata, misalnya **Router TIDAK diubah** atau **OLT dengan mode live DIUBAH sungguhan**. Membuka saklar selalu meminta konfirmasi bertanda LIVE (mis. **Izinkan tulis ke router**); menutup kembali ke simulasi tidak perlu konfirmasi.

Panduan memutuskan mode live ada di [panduan Owner](owner.md). Super admin boleh mengubah saklar dry-run, tetapi sebaiknya hanya setelah ada persetujuan owner.

## Koreksi jatuh tempo layanan

Di profil pelanggan, kartu **Layanan** (layanan aktif atau terisolir, bukan FASUM), tekan **Koreksi jatuh tempo**: isi tanggal baru dan **Alasan** (wajib, minimal 5 karakter). Hanya tanggal yang berubah; tidak ada pembayaran atau baris kas, dan status isolir tidak berubah otomatis (gunakan **Buka isolir** atau **Isolir sekarang** terpisah). Audit mencatat tanggal sebelum, sesudah, dan alasan. Fitur ini juga jalan keluar bila pembatalan pembayaran ditolak karena jatuh tempo sudah berubah; pembayaran hasil migrasi tetap tidak bisa dibatalkan.

## Pegawai & Akses

1. **Pegawai & Akses**: tambah pegawai (nama, nomor HP, catatan) dan pilih satu atau lebih peran. Untuk memberi akses masuk, isi email dan password (minimal 8 karakter; password umum atau yang memuat nama/email ditolak). Akun Super Admin lain hanya bisa diubah oleh Anda atau owner, dan akun Owner hanya oleh owner sendiri.
2. Satu orang boleh punya beberapa peran; menu dan tombol menyesuaikan gabungan hak akses. Untuk mengatur ulang password seseorang, ubah data pegawainya dan isi **Password baru**.
3. Nonaktifkan pegawai yang berhenti. Pegawai teknisi tetap tersimpan di riwayat work order lama.
4. Memberi atau mencabut peran **Owner** dan **Super Admin** ditolak untuk super admin; minta owner.

## Menjaga kesehatan sistem

### Status Server

Menu **Status Server** dibuka dengan satu kalimat putusan (mis. "Backup malam dan uji restore terakhir berhasil dan tidak ada reboot tertunda") lalu kartu **Backup malam ke NAS**, **Uji restore mingguan**, dan reboot untuk update kernel, masing-masing dengan status bertulisan (**Berhasil**, **Terlambat**, **Gagal**). Periksa setiap pagi bahwa kartu backup berstatus **Berhasil**. Reboot kernel menunggu persetujuan NOC (**Setujui reboot**); super admin juga boleh menyetujui dan membatalkan sebelum jendela reboot (bawaan pukul 02:30 WIB, 150 menit, ditunda saat backup).

### Template Pesan

Ubah teks WhatsApp di **Template Pesan**. Perubahan langsung berlaku untuk pesan berikutnya. Setiap template punya mode kirim (**Manual (salin / wa.me)**, otomatis, atau keduanya); mode otomatis baru berlaku bila **Aktifkan kirim otomatis** menyala. Pesan **ALARM_NOC** hanya otomatis.

### Pesan WhatsApp dan grup tujuan

Chat ID grup teknisi (work order) dan grup NOC (alarm) diisi di **Pengaturan > WhatsApp**, blok Grup WhatsApp teknisi dan Grup WhatsApp NOC. Menu **Pesan WhatsApp > Grup tujuan** mengelola baris yang sama dan juga bisa menambah grup lain. Chat ID bisa dipilih dari daftar grup WAHA bila nomor WAHA sudah bergabung. Selama grup NOC kosong, notifikasi alarm dilewati.

### Password PPPoE

Super admin boleh membuka password PPPoE (dengan audit), mengisi/mengubah **password bersama** di **Pengaturan > Jaringan & pengaman > Password PPPoE** (hanya berlaku untuk layanan baru; nilainya tidak pernah ditampilkan lagi dan perubahannya diaudit tanpa nilai), dan satu-satunya bersama owner yang boleh menimpa password satu layanan secara manual dari dialog **Password PPPoE** di profil pelanggan. Pada mode password bersama (bawaan) tombol **Buat ulang password** dan rotasi password tidak tersedia. Gunakan password manual hanya untuk kasus khusus (mis. layanan lama tanpa password tersimpan); kesiapan Go-Live memperingatkan bila ada layanan aktif yang berbeda dari password bersama.

### Impor Data

Menu **Impor Data** juga terbuka untuk super admin. Anda bisa mengunggah export spreadsheet, menjalankan **Simulasikan ...** untuk semua langkah, menyimpan langkah **Topologi**, **Pelanggan**, **Lead**, dan **Work Order** (setelah owner membuka kunci penyimpanan), serta menjalankan **Bandingkan dengan database**. Yang tidak bisa: membuka kunci penyimpanan, menyimpan langkah keuangan (**Pembayaran**, **Kas**, **Stok**), dan memakai mode **Timpa data yang sudah ada**; semuanya hanya owner. Tombol kunci tidak tampil untuk Anda, hanya statusnya. Cara kerja lengkap, urutan langkah, dan arti peringatan ada di [panduan Owner](owner.md#mengimpor-data-dari-spreadsheet).

### Audit log

Setiap perubahan data tercatat di audit. Gunakan tab **Riwayat** di profil pelanggan atau riwayat di work order dan tiket untuk melacak siapa mengubah apa.

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Pegawai tidak melihat menu yang seharusnya | Periksa perannya di **Pegawai & Akses**. |
| Simpan pengaturan ditolak | Baca pesan di bawah kolom dan di bilah simpan blok; nilai di luar rentang akan ditolak dan tombol **Simpan** nonaktif sampai diperbaiki. |
| Validasi gagal karena stok kurang | Lengkapi stok atau gunakan **Validasi tanpa potong stok** dengan alasan. |
| Pesan WhatsApp menumpuk berstatus menunggu | Normal selama kirim otomatis mati; kirim manual dari **Pesan WhatsApp**. |
