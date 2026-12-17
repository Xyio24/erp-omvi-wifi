# Panduan Super Admin

Untuk peran **Super Admin**. Super admin selalu lolos pemeriksaan peran seperti owner, kecuali memberi atau mencabut peran Owner dan Super Admin (hanya owner). Tugas khasnya: memvalidasi work order, mengelola pengaturan dan akun, serta menjaga kesehatan sistem. Fitur harian lain mengikuti panduan [Admin / CS](admin-cs.md), [Kasir](kasir.md), dan [NOC](noc.md).

## Menu yang tersedia

Semua menu. Yang paling sering dipakai: **Menunggu Validasi**, **Pengaturan**, **Pegawai & Akses**, **Status Server**, **Template Pesan**, dan **Laporan**.

## Memvalidasi work order

Validasi adalah langkah yang membuat hasil kerja teknisi berlaku: aktivasi layanan, pembayaran pertama, pemakaian stok, pencatatan fee, perangkat, dan topologi tersimpan sekaligus, lalu work order ditutup otomatis. Super admin, admin, dan owner boleh memvalidasi (keputusan owner: admin ikut memvalidasi secara bawaan). Hak admin dapat dicabut dengan membuang centang **Izinkan Admin ikut memvalidasi work order** di **Pengaturan > Work order**; pengaturan yang sudah tersimpan di server tidak berubah sendiri.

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

Menu **Pengaturan**: super admin dan owner dapat mengubah semua kartu; setiap perubahan tercatat di audit (siapa, kapan, nilai sebelum dan sesudah). Beberapa perubahan meminta konfirmasi karena berdampak ke perangkat.

| Kartu | Isi |
|---|---|
| Perusahaan | Nama, telepon, rekening, **Alamat perusahaan** (tercetak di kuitansi), **No. WhatsApp admin (untuk SSID hotspot)** (`62812...`) |
| Logo perusahaan | Unggah/ganti/hapus logo kuitansi (PNG, JPEG, WebP, maksimal 512 KB); hanya owner dan super admin |
| Paket layanan | Daftar paket: nama, kecepatan, harga per siklus, profil MikroTik, aktif/nonaktif (admin juga boleh) |
| Siklus tagihan | **Lama siklus (hari)**, bawaan 30 |
| Isolir | **Mode isolir** (Manual bawaan), toleransi hari (menggeser isolir otomatis dan daftar kandidat isolir di mode manual; bawaan 0), nama profil `ISOLIR`, batas masa isolir (bulan) |
| Reminder jatuh tempo | **Kirim H-...** (bawaan 2 dan 1) dan **Jam kirim** (09:00 WIB) |
| Job harian penagihan | Aktif atau tidak, jam job isolir, batas kandidat cabut (bulan) |
| Ambang redaman (NOC) | Peringatan, kritis, terlalu kuat, penurunan dari baseline |
| Provisioning ONU (ZTE C320) | VLAN PPPoE dan hotspot, profil VLAN dan T-CONT, **Template SSID hotspot** (tanpa mode uji sendiri; dry-run OLT ada di kartu OLT ZTE) |
| Cek coverage lead | **Radius maksimum ke ODP (meter)** (250) dan **Jumlah ODP kandidat yang ditampilkan** (5) |
| Fee & cashback | Nominal fee PSB, fee AE, cashback (bawaan 0) |
| Work order | Grup teknisi, kirim otomatis saat ditugaskan, siapa boleh memvalidasi |
| Inventaris (persetujuan RAB) | **Batas persetujuan Admin (rupiah)**; 0 = hanya owner/super admin yang menyetujui RAB |
| Poller NOC | Aktif atau tidak, interval, batas waktu SNMP, batas grafik traffic live (per pengguna, total, lama) |
| WhatsApp (WAHA) | **Aktifkan kirim otomatis** (mati selama parallel run, menyala sejak H0; saat dinyalakan, pesan Ditahan yang basi dibatalkan otomatis), jeda minimum dan maksimum, batas per hari |
| MikroTik (aksi jaringan) | **Mode uji (dry-run)** global (aktif) dan batas perintah tulis per router per menit (bawaan 60) |
| OLT ZTE | **Mode uji (dry-run)** global (aktif) |
| Format ID pelanggan | Skema ID (bawaan: angka kode ODP ditambah nomor port) |
| Cara pembayaran | Rekening dan e-wallet untuk halaman publik (admin juga boleh mengubah) |
| Lainnya | Helpdesk (SLA), Alarm NOC, Kotak Masuk WhatsApp, Voucher hotspot, GenieACS, Payment gateway, Portal pelanggan |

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

Menu **Status Server** menampilkan backup malam ke NAS, uji restore, dan reboot untuk update kernel. Periksa setiap pagi bahwa backup terakhir berhasil. Reboot kernel menunggu persetujuan NOC (**Setujui reboot**); super admin juga boleh menyetujui dan membatalkan sebelum jendela reboot (bawaan pukul 02:30 WIB, 150 menit, ditunda saat backup).

### Template Pesan

Ubah teks WhatsApp di **Template Pesan**. Perubahan langsung berlaku untuk pesan berikutnya. Setiap template punya mode kirim (**Manual (salin / wa.me)**, otomatis, atau keduanya); mode otomatis baru berlaku bila **Aktifkan kirim otomatis** menyala. Pesan **ALARM_NOC** hanya otomatis.

### Pesan WhatsApp dan grup tujuan

Di **Pesan WhatsApp > Grup tujuan** kelola Chat ID grup (grup teknisi untuk work order, grup NOC untuk alarm). Chat ID bisa dipilih dari daftar grup WAHA bila nomor WAHA sudah bergabung. Selama grup NOC kosong, notifikasi alarm dilewati.

### Password PPPoE

Super admin boleh membuka password PPPoE (dengan audit), mengisi/mengubah **password bersama** di **Pengaturan > Password PPPoE** (hanya berlaku untuk layanan baru; nilainya tidak pernah ditampilkan lagi dan perubahannya diaudit tanpa nilai), dan satu-satunya bersama owner yang boleh menimpa password satu layanan secara manual dari dialog **Password PPPoE** di profil pelanggan. Pada mode password bersama (bawaan) tombol **Buat ulang password** dan rotasi password tidak tersedia. Gunakan password manual hanya untuk kasus khusus (mis. layanan lama tanpa password tersimpan); kesiapan Go-Live memperingatkan bila ada layanan aktif yang berbeda dari password bersama.

### Audit log

Setiap perubahan data tercatat di audit. Gunakan tab **Riwayat** di profil pelanggan atau riwayat di work order dan tiket untuk melacak siapa mengubah apa.

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Pegawai tidak melihat menu yang seharusnya | Periksa perannya di **Pegawai & Akses**. |
| Simpan pengaturan ditolak | Baca pesan di bawah kolom; nilai di luar rentang akan ditolak. |
| Validasi gagal karena stok kurang | Lengkapi stok atau gunakan **Validasi tanpa potong stok** dengan alasan. |
| Pesan WhatsApp menumpuk berstatus menunggu | Normal selama kirim otomatis mati; kirim manual dari **Pesan WhatsApp**. |
