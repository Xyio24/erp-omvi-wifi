# Panduan Admin / CS

Untuk peran **Admin / CS**. Admin adalah pengelola harian: pelanggan, work order, tiket, penagihan, dan koordinasi dengan teknisi, kasir, dan NOC. Admin juga boleh memakai fitur Kasir dan sebagian fitur NOC (lihat [panduan NOC](noc.md) dan [panduan Kasir](kasir.md)).

## Menu yang tersedia

Dashboard, Pelanggan, Lead & Sales, Work Order, Menunggu Validasi, Tiket, Inbox WhatsApp, Kasir, Penagihan, Keuangan, Inventaris, Laporan, Topologi FTTH, Peta Jaringan, NOC, Alarm, Provisioning ONU, Perangkat ACS, Router MikroTik, Voucher Hotspot, Rekonsiliasi MikroTik, Pesan WhatsApp, Template Pesan, Pegawai & Akses, Pengaturan (terbatas), dan Status Server. Menu Template Pesan, Pegawai & Akses, dan Pengaturan hanya tampil untuk admin, NOC, super admin, dan owner (tidak untuk kasir, sales, dan teknisi).

Yang **tidak** bisa dilakukan admin secara bawaan:

- Mengubah Pengaturan, kecuali kartu **Cara pembayaran** (owner dan super admin mengubah sisanya).
- Mengoreksi jatuh tempo layanan (**Koreksi jatuh tempo** hanya untuk owner dan super admin).
- Membuka password PPPoE (hanya owner, super admin, NOC). Pada mode **password bersama** (bawaan) semua pelanggan memakai satu password yang sama dan admin tidak membuat ulang password; password bersama diisi owner/super admin di **Pengaturan > Password PPPoE**.
- Memberi atau mencabut peran Owner dan Super Admin (hanya owner).
- Mengubah data akun **Owner** (nama, telepon, catatan, peran, status, password): hanya owner sendiri. Akun **Super Admin** hanya bisa diubah owner atau super admin. Tombol **Ubah** tidak tampil untuk akun-akun itu dan server menolak (403) bila dicoba lewat cara lain.

## Pelanggan

### Mencari dan membaca profil

1. Menu **Pelanggan**: ketik di kolom **Cari pelanggan** (ID, nama, nomor HP). Filter: **Status layanan**, **Area**, **Jatuh tempo** (Lewat jatuh tempo, Segera jatuh tempo ≤ 3 hari), **Fasum**, dan **Belum ada titik lokasi rumah**.
2. Klik baris untuk membuka profil. Tab profil: **Ringkasan**, **Layanan**, **Tagihan**, **Perangkat**, **Jaringan** (grafik NOC), **Riwayat**, **Tiket**, **Lokasi**.

### Menambah pelanggan baru secara langsung

Biasanya pelanggan baru berasal dari lead (lihat [panduan Sales](sales.md) dan bagian PSB di bawah). Untuk menambah langsung:

1. **Pelanggan > Tambah pelanggan**.
2. Isi **Data pelanggan** (nama, nomor HP, alamat, dan seterusnya), lalu **Layanan & port ODP**: pilih paket dan port ODP.
3. ID pelanggan terbit otomatis dari kode ODP dan nomor port (contoh: ODP `DENG 1.1.1.1.3` port 7 menjadi `111137`). ID ini juga menjadi username PPPoE dan tidak berubah walau pelanggan pindah ODP.
4. Simpan. Layanan dibuat dengan status **Menunggu pasang** dan password PPPoE diisi otomatis dengan **password bersama** (terenkripsi; tidak dibuat acak per pelanggan). Bila password bersama belum diisi di Pengaturan, layanan tetap bisa dibuat tetapi tidak bisa diaktifkan atau diprovisioning sampai owner/super admin mengisinya.

### Mengubah data dan layanan

Di profil pelanggan:

- **Ubah data**: nama, kontak, alamat, titik lokasi. ID pelanggan tidak bisa diubah.
- **Tambah layanan**: layanan kedua untuk pelanggan yang sama.
- **Ganti paket**: setelah disimpan, sinkron secret PPPoE (profil paket baru) diantrekan ke MikroTik; saat dry-run hanya dicatat.
- **Pindah port**: memindahkan layanan ke port ODP lain.
- **Koreksi jatuh tempo** (hanya owner dan super admin, tombol ini tidak tampil untuk admin): bila jatuh tempo salah, minta owner atau super admin.
- **Ubah status**: Aktif, Isolir, Ditangguhkan, atau Berhenti sesuai urutan yang sah. Memilih **Isolir** atau kembali **Aktif** juga mengantrekan perintah isolir atau buka isolir ke router.
- **Jaringan (MikroTik)** pada kartu layanan: tombol **Isolir sekarang** (layanan aktif), **Buka isolir** (layanan isolir), **Putus sesi**, **Sinkron secret**, dan **Nonaktifkan secret**. Semuanya lewat antrean aman dan masih dry-run; hasilnya muncul di riwayat di bawah tombol.
- **Tunda isolir**: lihat bagian Penagihan di bawah.
- **Password PPPoE**: semua pelanggan memakai satu password bersama, jadi tombol **Buat ulang password** tidak tersedia (bila dipaksa lewat API, hasilnya ditolak dengan penjelasan) dan tidak ada rotasi password per pelanggan. Hanya bila owner mengembalikan mode ke **password unik** (Pengaturan > Password PPPoE), tombol **Buat ulang password** muncul lagi dan password baru dilihat oleh owner, super admin, atau NOC. Admin tidak bisa melihat password PPPoE.

NIK dan foto KTP boleh dilihat admin. Foto rumah dan lampiran lain ada di kartu **Foto & lampiran**.

## Lead dan pasang baru (PSB)

### Alur PSB dari awal sampai aktif

1. **Lead masuk**: sales atau admin mencatat lewat **Lead & Sales > Tambah lead** (atau **Form cepat**). Isi titik rumah supaya sistem bisa **Cek coverage** (radius bawaan 250 meter, 5 kandidat ODP).
2. **Admin memeriksa lead** dan menekan **Konversi ke WO PSB**. Isi **Paket**, **Tanggal pasang**, pilih **Teknisi**, dan **Catatan untuk teknisi (opsional)**. Sistem membuat pelanggan berstatus Menunggu pasang, memesan port ODP, dan membuat work order PSB.
3. **Work order dikirim ke teknisi.** Bila teknisi dipilih, pesan dikirim ke grup WhatsApp teknisi. Selama kirim otomatis mati, pesan berstatus menunggu: buka detail work order, kartu **Pesan ke grup teknisi**, lalu **Buka WhatsApp** atau **Salin teks**, kirim ke grup, dan tandai terkirim.
4. **Teknisi mengerjakan** dan mengirim hasil (lihat [panduan Teknisi](teknisi.md)). Status menjadi **Menunggu validasi**.
5. **NOC atau admin mendaftarkan ONU** di OLT lewat **Provisioning ONU > Antrean PSB**. Perintah masih dry-run sampai owner mengaktifkan live.
6. **Super admin memvalidasi** (lihat bagian berikutnya). Layanan menjadi **Aktif** sejak tanggal pasang, jatuh tempo pertama dihitung, pembayaran pertama dan stok dicatat.
7. **Pesan aktivasi** ke pelanggan disiapkan; kirim manual lewat tombol **Buka WhatsApp**.

Bila work order PSB dibatalkan, lead kembali **Dijadwalkan**; ID pelanggan yang sudah terbit tidak dipakai ulang.

Lead yang sudah terjadwal atau terhubung ke work order tidak bisa dihapus, hanya dibatalkan atau ditolak.

## Work order

### Membuat work order

1. **Work Order > Buat WO** (halaman **Buat work order**).
2. Pilih satu **Jenis pekerjaan**: Buka area, Bangun RK, Bangun ODP, Pasang baru (PSB), Gangguan, Cabut layanan, Pindah alamat, atau Ganti perangkat. Isi data awal sesuai jenis (area, RK, pelanggan).
3. Isi **Judul (opsional)**, **Prioritas**, **Tanggal jadwal**, dan **Catatan**.
4. Pilih **Teknisi (opsional)**. Yang dipilih pertama menjadi ketua tim (bertanda **ketua**). Tanpa teknisi, work order tersimpan sebagai **Draf**.
5. Tekan **Buat & tugaskan** (atau **Simpan sebagai draf** bila tanpa teknisi) di bilah bawah yang selalu terlihat. Selama data belum lengkap, tombol nonaktif dan alasannya tertulis di sampingnya (mis. "Pilih pelanggan"). Work order yang sudah punya teknisi langsung berstatus **Ditugaskan** dan pesannya disiapkan untuk grup teknisi.

Data awal (area, RK, pelanggan) tidak bisa diubah; batalkan work order lalu buat baru bila salah.

### Mengelola work order

Di bawah judul detail work order tampil nomor WO, status, prioritas, dan **jalur serat** layanan (RK, ODP, port; hop terakhir digarisbawahi) bila work order terhubung ke jaringan. Di sampingnya ada satu tombol langkah berikutnya yang mengikuti status: **Mulai kerjakan**, **Periksa untuk validasi** (melompat ke panel validasi), atau **Tugaskan teknisi**. Aksi lain ada di menu **Aksi lain**: **Ubah teknisi**, **Ubah work order**, **Kirim ulang ke grup**, **Kembalikan untuk revisi** (saat **Menunggu validasi**, catatan wajib), dan **Batalkan work order** (alasan wajib). Ringkasan (teknisi, jadwal, pelanggan, paket, PPPoE, area) dan **Kelengkapan hasil** ada di kolom kanan; di HP kolom itu pindah ke bawah.

Daftar work order bisa dilihat sebagai **Papan** (satu lajur per status) atau **Daftar**; di HP bawaannya **Daftar**.

NOC boleh membuat dan mengelola work order jenis Gangguan saja. Kasir tidak punya akses work order.

## Memvalidasi work order

Menu **Menunggu Validasi** berisi hasil kerja teknisi yang menunggu pemeriksaan; yang terlama paling atas. Filter: **Jenis WO**, **Area**, **Teknisi** (di HP lewat tombol **Filter**). Angka di samping menu menunjukkan jumlah antrean. Kolom **Kelengkapan** berisi tag **n isian belum lengkap** bila ada isian wajib yang kosong, atau **Lengkap**. Kolom **Menunggu** menunjukkan berapa lama hasil kerja sudah menunggu.

Validasi dilakukan oleh admin, super admin, atau owner (keputusan owner: admin ikut memvalidasi secara bawaan). Owner dapat mencabut hak admin dengan membuang centang **Izinkan Admin ikut memvalidasi work order** di **Pengaturan > Work order**; admin yang kehilangan hak itu tetap boleh memeriksa dan **Kembalikan untuk revisi**.

1. Buka work order dari antrean. Periksa **Hasil kerja**, foto, dan **Kelengkapan hasil**.
2. Bila kurang, tekan **Kembalikan untuk revisi**, tulis catatan jelas. Teknisi melihatnya sebagai **Perlu revisi**.
3. Bila sudah benar, buka panel **Validasi {jenis}** (paling atas di halaman, atau lewat tombol **Periksa untuk validasi**; tag **Siap divalidasi** atau **Belum bisa divalidasi** menunjukkan apakah semua syarat terpenuhi). Isi **Tanggal pemasangan** bila berbeda. Bila dikosongkan, sistem memakai tanggal di hasil kerja teknisi; bila teknisi juga tidak mengisinya, dipakai **tanggal hasil kerja diterima server** (waktu WO dikirim, WIB), bukan tanggal validasi. Tanggal validasi hanya dipakai bila WO tidak punya waktu kirim. Tanggal tidak boleh di masa depan.
4. Baca **Yang akan terjadi saat divalidasi**: aktivasi layanan (aktif sejak tanggal pasang, jatuh tempo pertama), pembayaran pertama (nominal, masuk ke akun kas, periode), perangkat dan topologi, stok yang terpakai, fee yang dicatat, dan tindakan router. Mode router tertulis pada penanda: **Simulasi: Router** (perintah hanya dicatat, router tidak diubah) atau **LIVE: Router** (penanda merah padat, router diubah sungguhan).
5. Perhatikan **Yang menghalangi validasi** bila ada (misalnya stok kurang). Bila stok memang belum dimigrasi, centang **Validasi tanpa potong stok (stok belum dimigrasi)** dan isi alasannya.
6. Tekan **Validasi**, lalu konfirmasi **Validasi {kode}?**. Semua efek tersimpan sekaligus; bila ada yang gagal, tidak ada yang berubah. Work order lalu ditutup otomatis.
7. Jendela **Work order tervalidasi** menampilkan **Aksi router diantrekan** dengan penanda mode yang sama, lalu pesan aktivasi untuk pelanggan: **Salin teks** atau **Buka WhatsApp**.

Efek yang bisa muncul **Perlu ditinjau** (misalnya SN ONT pada pencabutan berbeda dari yang terpasang) tidak memblokir validasi tetapi ditandai di timeline.

## Tiket

Menu **Tiket** untuk keluhan pelanggan; admin, NOC, dan kasir boleh membuat dan menangani tiket.

1. **Tiket baru**: isi **Saluran** (WhatsApp, Telepon, Datang langsung), **Pelanggan** dan **Layanan yang bermasalah** (kosongkan hanya bila penelepon belum dikenal; tiket tanpa pelanggan tidak bisa dibuatkan work order), **Kategori**, **Prioritas**, **Subjek**, **Keterangan**, dan **Penanggung jawab**.
2. Target penyelesaian (SLA) dihitung 24 jam sehari: Mendesak 4 jam, Tinggi 8 jam, Normal 24 jam, Rendah 72 jam. Mengganti prioritas menghitung ulang SLA. SLA tidak berhenti saat **Menunggu pelanggan**.
3. Pesan ke pelanggan (tiket dibuat dan tiket selesai) disiapkan sebagai pesan WhatsApp manual; kirim dari bagian **Pesan ke pelanggan** di detail tiket.
4. Untuk keluhan lapangan (Internet mati, lambat, putus-putus), tekan **Buat WO gangguan** (boleh admin, NOC, dan kasir; kasir tetap tanpa menu Work Order): isi teknisi dan tanggal; tiket otomatis selesai saat work order divalidasi.
5. Tiket selesai bisa dibuka lagi lewat **Aksi lain** > **Buka tiket lagi** dengan alasan.

Di detail tiket, tombol di samping judul adalah langkah berikutnya (**Buat WO gangguan**, **Mulai proses**, atau **Selesaikan**); **Tugaskan**, **Ubah tiket**, dan perubahan status lain ada di menu **Aksi lain**. Saat menulis komentar, pilih **Internal** atau **Untuk pelanggan**. Komentar "untuk pelanggan" hanya ditandai (tag **Untuk pelanggan** di riwayat) agar mudah disampaikan; tidak otomatis dikirim lewat WhatsApp. Catatan internal tidak pernah sampai ke pelanggan.

Daftar tiket bisa dilihat sebagai **Papan** atau **Daftar** (bawaan di HP: **Daftar**).

Tiket otomatis dari alarm jaringan (ODP, RK, PON, OLT setelah 5 menit) muncul dengan saluran **Alarm** dan tidak ditutup otomatis saat jaringan pulih.

## Inbox WhatsApp

Menu **Inbox WhatsApp** menampilkan pesan masuk dari pelanggan. Balasan otomatis (kata kunci) dimatikan; staf membalas manual.

1. Pilih percakapan. Bila nomor belum dikenali, tekan **Tautkan ke pelanggan** dan pilih pelanggan yang benar.
2. Ketik **Isi balasan**, tekan **Balas**. Selama kirim otomatis mati, balasan menunggu: tekan **Buka WhatsApp** atau **Salin**, kirim sendiri, lalu **Tandai terkirim**.
3. Dari pesan keluhan, tekan **Buat tiket**. Tiket tertaut ke percakapan.

Pesan masuk disimpan 12 bulan lalu dihapus otomatis.

## Penagihan dan isolir

Menu **Penagihan** (admin dan kasir) punya empat tab. Kartu di atas menunjukkan **Mode isolir** (saat ini **Manual**), **Jadwal job harian**, jumlah **Reminder hari ini**, dan **Layanan isolir**.

### Yang dilakukan sistem otomatis

- Setiap hari worker menghitung **kandidat isolir**, menyiapkan **reminder** H-2 dan H-1 (bawaan pukul 09:00 WIB), dan menghitung **kandidat cabut**.
- Pada mode **Manual**, job tidak mengisolir siapa pun. Isolir hanya terjadi saat admin menekan tombol.
- Pesan reminder dan isolir tersimpan dengan status menunggu selama kirim otomatis WhatsApp mati (parallel run); kasir atau admin mengirimnya manual dari tab **Reminder hari ini**. Sejak H0 kirim otomatis menyala dan pesan terkirim sendiri. Pelanggan yang jatuh tempo hari ini mendapat template **REMINDER_H0** (jatuh tempo hari ini), H-1 memakai REMINDER_H1, H-2 atau lebih memakai REMINDER_H2 (atur di **Template Pesan**).

### Mengisolir kandidat

1. Tab **Kandidat isolir**: layanan aktif (bukan FASUM) yang lewat jatuh tempo (ditambah **toleransi hari** di Pengaturan > Isolir bila diisi; toleransi ini juga menggeser daftar di mode manual, bawaannya 0 hari) dan tidak sedang ditunda.
2. Centang layanan yang akan diisolir (atau **Pilih semua**) lalu tekan **Isolir terpilih (n)**.
3. Konfirmasi **Isolir n layanan?** dengan **Isolir sekarang**. Status menjadi Isolir, riwayat isolir tercatat, dan perintah ke MikroTik diantrekan (dry-run sampai live).
4. Periksa hasil di profil pelanggan: tab **Layanan** (bagian **Jaringan (MikroTik)**) atau tab **Riwayat** (**Riwayat isolir**).

### Menunda isolir

Tombol **Tunda** pada baris kandidat: isi **Tunda sampai tanggal** (maksimal 60 hari dari hari ini) dan **Alasan (wajib)**. Hanya untuk layanan aktif non-FASUM, dan hilang otomatis bila status layanan berubah. **Batalkan tunda** membatalkannya.

### Kandidat cabut

Tab **Kandidat cabut** berisi layanan yang terisolir lebih lama dari batas (bawaan 3 bulan). Tekan **Buat WO Dismantle** untuk membuat work order cabut layanan; setelah divalidasi, layanan berhenti dan port ODP bebas lagi. Kartu umur isolir di atas menunjukkan jumlah per kelompok umur dan perkiraan tagihan (satu periode per layanan).

### Menjalankan job sekarang

Tombol **Jalankan sekarang** membuka dialog **Jalankan job sekarang**: pilih **Semua job** atau salah satu, lalu **Jalankan**. Aman diulang: isolir hanya untuk layanan yang masih memenuhi aturan, dan reminder tidak pernah ganda. Tab **Riwayat job** mencatat setiap run.

## Pembayaran dan keuangan

- Admin boleh memakai **Kasir** seperti kasir (lihat [panduan Kasir](kasir.md)) dan punya dua hak tambahan: **Nominal manual (admin)** dengan alasan wajib (tercatat di kuitansi dan audit), dan **Batalkan** pembayaran dari **Riwayat pembayaran**.
- Pembayaran hasil migrasi spreadsheet tidak bisa dibatalkan. Jatuh tempo yang salah dikoreksi owner atau super admin lewat **Koreksi jatuh tempo** di profil pelanggan; koreksi itu tidak membuat pembayaran atau baris kas.
- Kuitansi memuat alamat dan logo perusahaan (diisi di **Pengaturan > Perusahaan** oleh owner atau super admin).
- **Keuangan** memuat tab **Ringkasan**, **Buku Kas**, **Transfer**, **Kategori**, **Fee & Cashback**, **Kasbon**, **Pembayaran Online**, dan **Laporan**. Nominal fee dan cashback saat ini 0 sampai owner mengisinya di **Pengaturan > Fee & cashback**.
- Baris kas hasil migrasi yang ditandai perlu dicek difilter lewat **Perlu dicek** di **Buku Kas**; admin yang memeriksa dan mengategorikannya.
- **Menautkan baris kas lama ke pegawai tanpa menghitung uang dua kali.** Buka baris di **Buku Kas** (hanya baris manual atau hasil migrasi yang belum dikoreksi; baris dari Kasir, Fee, atau Kasbon terkunci):
  - **Ubah keterangan**: untuk kategori fee (Fee PSB Teknisi, Fee AE/Sales) dan kasbon muncul isian **Pegawai**. Pilih pegawainya lalu **Simpan**; tidak ada baris kas baru.
  - **Jadikan kasbon** (uang keluar): pilih pegawai dan keterangan, lalu **Jadikan kasbon**. Baris yang sudah ada ditautkan sebagai kasbon; tidak dibuat baris kas baru dan saldo tidak berubah. Kasbon muncul di tab **Kasbon**.
  - **Tautkan pengembalian** (uang masuk): pilih pegawai, pilih kasbon terbuka yang dikembalikan (hanya yang sisanya cukup untuk nominal baris), lalu **Tautkan pengembalian**. Saldo kas tidak berubah, sisa kasbon berkurang.
  - Nominal baris harus sama dengan kasbon/pengembaliannya; salah arah (keluar/masuk) ditolak. Pembatalan tetap lewat tab **Kasbon**.

## Inventaris

Menu **Inventaris** (tab **Barang**, **Mutasi**, **Aset ONT**, **Model ONT**, **RAB / Pembelian**, **Supplier**): catat penerimaan barang, mutasi, dan aset ONT. Stok keluar tidak pernah membuat saldo negatif; koreksi stok (adjust) hanya admin. RAB disetujui owner atau super admin; **Admin boleh menyetujui RAB yang totalnya sampai batas nominal yang ditentukan owner** (Pengaturan > Inventaris). RAB di atas batas, atau selama batas masih 0, menunggu owner/super admin; tombol **Setujui** hanya tampil bila Anda boleh menyetujuinya dan dialog RAB menjelaskan bila belum.

## Topologi, peta, dan jaringan

Admin dan NOC boleh mengubah **Topologi FTTH** dan jalur kabel di **Peta Jaringan**; peran lain hanya membaca. Menghapus RK atau ODP juga menghapus fotonya. Menu **Router MikroTik** dan **Rekonsiliasi MikroTik** tersedia untuk admin dan NOC (lihat [panduan NOC](noc.md)); mode live router tetap diputuskan owner.

## Pegawai, template, dan pesan

- **Pegawai & Akses**: tambah pegawai, isi nomor HP, beri satu atau lebih peran, dan buat login (email dan password minimal 8 karakter; password yang terlalu umum seperti `password1` atau `12345678`, atau yang memuat nama/email, ditolak). Hanya owner yang boleh memberi atau mencabut peran Owner atau Super Admin.
- **Template Pesan**: ubah teks WhatsApp (konfirmasi bayar, reminder, isolir, aktivasi, work order, tiket). Perubahan langsung berlaku untuk pesan berikutnya. Pesan alarm NOC hanya otomatis.
- **Pesan WhatsApp**: antrean dan log semua pesan. Tombol **Tulis pesan** membuat pesan dari template ke pelanggan atau grup; **Buka WhatsApp** dan **Salin** untuk kirim manual, **Tandai terkirim** setelahnya.

## Laporan

Menu **Laporan** memuat laporan Pendapatan, Piutang & umur tunggakan, Pelanggan, Operasional, Keuangan, dan Inventaris dengan ekspor CSV atau XLSX. Setiap ekspor tercatat di audit. Tunggakan dihitung satu periode harga paket per layanan.

## Masalah yang sering muncul

| Gejala | Penyebab dan tindakan |
|---|---|
| Pelanggan sudah bayar tetapi internet masih terisolir | Router masih dry-run atau perintah buka isolir gagal. Cek profil pelanggan (tab **Riwayat**, bagian **Riwayat isolir**); minta NOC memeriksa dan, bila perlu, tekan **Buka isolir** atau **Sinkron secret** di tab **Layanan**. |
| Tombol **Validasi** tidak ada | Owner mencabut hak validasi admin di **Pengaturan > Work order**, atau work order belum **Menunggu validasi**. |
| Validasi ditolak karena stok kurang | Lengkapi stok di Inventaris, atau centang **Validasi tanpa potong stok** dengan alasan. |
| Pesan WhatsApp tidak terkirim | Selama parallel run kirim otomatis mati: kirim manual dari **Pesan WhatsApp** atau tombol **Buka WhatsApp**. Sejak H0 kirim otomatis menyala; pesan yang status **Gagal** bisa dicoba ulang dari **Pesan WhatsApp**. Pesan **Ditahan** lebih dari 24 jam tidak dikirim otomatis: kirim manual atau batalkan. |
| Pesan Ditahan tiba-tiba **Dibatalkan** | Saat owner menyalakan kirim otomatis, pesan Ditahan yang basi (lebih dari 24 jam, reminder yang sudah dibayar, isolir yang sudah tidak berlaku) dibatalkan otomatis dengan alasan "basi saat kirim otomatis dinyalakan" supaya tidak terkirim ke pelanggan. Bila masih perlu dikirim, kirim manual atau buat pesan baru. |
| Layanan tidak muncul di kandidat isolir | FASUM, sedang ditunda, belum lewat jatuh tempo, atau bukan layanan aktif. |
| Port ODP penuh saat konversi | Pilih ODP lain dari hasil **Cek coverage**. |
