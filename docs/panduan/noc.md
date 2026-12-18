# Panduan NOC

Untuk peran **NOC**. NOC memantau jaringan, menangani alarm, mendaftarkan ONU baru di OLT, mengelola router MikroTik, dan menyetujui reboot server. Admin juga boleh memakai menu jaringan di panduan ini.

## Menu yang tersedia

Dashboard (hitungan pelanggan dan jaringan, plus **MRR dan tunggakan**; tanpa saldo kas dan laba), Pelanggan (hanya baca, tanpa NIK dan foto KTP), Work Order (membuat dan mengelola jenis **Gangguan**), Tiket, Inbox WhatsApp, Inventaris, **Laporan**, Topologi FTTH, Peta Jaringan, **NOC**, **Alarm**, **Provisioning ONU**, **Perangkat ACS**, **Router MikroTik**, **Voucher Hotspot**, **Rekonsiliasi MikroTik**, Pesan WhatsApp, **Template Pesan**, **Pegawai & Akses** (hanya daftar nama dan peran), **Pengaturan** (hanya baca), dan **Status Server**.

NOC tidak mengubah Pengaturan: halamannya hanya bisa dibaca. Pengaturan seperti Poller NOC, ambang redaman, dan mode dry-run diubah owner atau super admin.

### Yang boleh dan tidak boleh dilihat NOC

- **Dashboard dan Laporan**: NOC melihat MRR, pendapatan, dan tunggakan di dashboard, serta laporan **Pendapatan** dan **Piutang & umur tunggakan** (termasuk daftar tunggakan dan unduhan CSV/XLSX; setiap unduhan tercatat di audit). Laporan keuangan (laba rugi, arus kas, komisi, kasbon), nilai stok, menu **Keuangan** dan menu **Penagihan** tetap tertutup bagi NOC.
- **Foto work order**: NOC boleh melihat dan mengunggah foto work order semua jenis (PSB, RK, ODP, Gangguan, dan lainnya) seperti admin, di kartu **Foto & lampiran** pada detail work order. Menghapus foto tetap hanya admin.

## Keadaan saat ini yang memengaruhi pekerjaan NOC

- **Poller NOC mati secara bawaan.** Halaman **NOC** dan **Alarm** hanya berisi data bila poller dinyalakan di **Pengaturan > Poller NOC** setelah OID SNMP ZTE diverifikasi (lihat `docs/noc-verifikasi-snmp.md`). Bila halaman kosong atau berisi peringatan "Data NOC basi", periksa itu dulu.
- **Router dan OLT masih dry-run.** Perintah isolir, buka isolir, sinkron secret, provisioning, reboot, dan ganti WiFi hanya dicatat; perangkat tidak berubah. Live dinyalakan owner per router (kotak **Izinkan mode live** di data router) dan per OLT (**OLT & mode**), ditambah pengaturan global.
- **Notifikasi alarm ke grup NOC** memakai WhatsApp; selama kirim otomatis mati dan grup NOC belum diisi, notifikasi dilewati. Pantau halaman **Alarm** dan lencana di menu.

## Memantau jaringan

### Halaman NOC

Menu **NOC** diperbarui otomatis tiap 30 detik. Di bawah judul tertulis **Data pukul** (jam data terakhir) dan **Detak poller**. Bila pembaruan gagal atau data lebih tua dari dua kali jeda pembaruan, muncul tulisan **Pembaruan tertunda, data terakhir pukul ...** dengan tombol **Perbarui sekarang**; angka di halaman tetap tampil, tetapi itu angka lama.

Urutan halaman dari atas:

- **Kondisi jaringan**: satu kalimat. "Normal: ... dari ... ONU online" bila tidak ada alarm mayor atau kritis aktif; bila ada, tertulis jumlah gangguan aktif dan pelanggan terdampak, dan seluruh baris itu menjadi tautan **Buka alarm** ke halaman Alarm.
- **Angka utama**: **ONU online**, **ONU bermasalah** (LOS, dying gasp, offline, dan lainnya), **PPPoE online**, **PPPoE offline**.
- **Status ONU**: satu batang bertumpuk dengan jumlah per status (bekerja dahulu, lalu LOS, dying gasp, offline, gagal otentikasi, sync MIB). Nama status tertulis di batang bila ruangnya cukup dan selalu tertulis di daftar di bawahnya, jadi tidak perlu membedakan warna.
- **ONU bermasalah (redaman)**: ONU dengan RX di bawah ambang peringatan atau kritis, terlalu kuat, atau turun dari baseline instalasi (hanya pengukuran saat instalasi atau dari teknisi; redaman dari spreadsheet hasil migrasi tidak dipakai sebagai baseline) (ambang bawaan: peringatan di bawah -25 dBm, kritis di bawah -27 dBm, terlalu kuat di atas -8 dBm, turun lebih dari 2 dB). Kolom **Status** bertuliskan Normal, Peringatan, Terlalu kuat, atau Kritis. Tombol **Grafik** di tiap baris membuka grafik pelanggan itu di bawah tabel; **Tutup grafik** menutupnya.
- **Perangkat**: status OLT dan router (Normal, Gagal, Belum pernah di-poll, Belum dikonfigurasi).
- **Perubahan status ONU (24 jam terakhir)**: status lama, lalu status baru.

Di layar ponsel tabel berubah menjadi kartu per baris dengan isi yang sama.

### Grafik pelanggan

Grafik yang sama tampil di bawah tabel ONU bermasalah dan di tab **Jaringan** profil pelanggan. Pilih **Rentang** (6 jam sampai 30 hari).

- **Redaman ONU**: garis RX ONU, RX OLT, dan TX ONU. Pita ambang bertuliskan langsung di grafik ("Kritis < -27 dBm", "Peringatan < -25 dBm", "Terlalu kuat > -8 dBm"), ditambah garis putus-putus **Baseline instalasi** bila ada.
- **Traffic**: **Unduh** (ke pelanggan) dan **Unggah** (dari pelanggan) dalam Mbps.
- **Linimasa status ONU**: batang per status dengan nama status tertulis di dalamnya bila ruangnya cukup; ringkasan persentase tertulis di bawahnya.
- **Traffic live**: tekan **Mulai** (tombol besar, mudah disentuh). Baris status menulis **Menyambung…**, **Berjalan**, **Dijeda**, **Berhenti**, atau **Terputus** dan dibacakan pembaca layar. Selama berjalan tampil hitung mundur **Berhenti otomatis dalam m:dd**; tekan **Jeda** untuk berhenti, **Lanjutkan** untuk membuka lagi. Grafik tidak memakai animasi.

Setiap grafik punya ringkasan tertulis dan tombol **Tabel** untuk menampilkan datanya sebagai tabel.

Grafik traffic live dibatasi per pengguna, total server, dan lama per sesi (bawaan 3, 30, dan 5 menit; owner atau super admin dapat mengubahnya di Pengaturan > Poller NOC).

### Peta jaringan

Menu **Peta Jaringan** menggambar OLT, RK, ODP, rumah pelanggan, dan kabel. Panel **Kontrol peta** ada di kiri (di ponsel menjadi lembar di bawah layar) dan berisi:

- **Cari kode ODP/pelanggan**: tekan Enter untuk terbang ke titik itu dan membuka infonya; bila tidak ada yang cocok tertulis "Tidak ada titik yang cocok.".
- **Layer & alat**: kotak centang per layer, **Cari ODP terdekat**, **Muat ulang data peta**, dan **Ubah jalur kabel** (saat aktif tertulis **Mode ubah kabel**).
- **Keterangan**: legenda simbol. Kabel memakai satu warna; kelas kabel terbaca dari tebal garis dan pola putus-putusnya. Pelanggan **Isolir** berwarna abu-abu dengan ikon gembok, pelanggan **Menunggu pasang** diberi cincin, dan ODP yang penuh atau hampir penuh diberi garis tepi gelap. Label ODP bertuliskan sisa port, misalnya "3 kosong".
- **Alarm NOC** (hanya peran yang boleh melihat alarm): lencana di kanan atas titik, persegi merah untuk mayor/kritis dan segitiga kuning untuk minor/info. Lencana tidak mengganti warna dasar titik.

Info titik menampilkan **Jalur serat** dari OLT ke titik itu; tekan Escape atau **Tutup info titik** untuk menutupnya. Bila sebagian data peta gagal dimuat, tertulis "Sebagian data peta gagal dimuat" dengan tombol **Coba lagi**. Di halaman **Topologi FTTH**, daftar OLT menulis mode efektif tiap OLT, misalnya "Simulasi: OLT ..." selama live mati.

### Profil pelanggan

Di profil pelanggan, tab **Jaringan** menampilkan kartu **Alarm jaringan** (alarm ONU pelanggan, penyebab di atasnya, dan riwayat terakhir) serta grafik traffic, redaman, dan riwayat status. Tab **Layanan** menampilkan data ONU dan tombol jaringan (lihat di bawah).

## Alarm

Menu **Alarm** (tab **Aktif**, **Riwayat**, dan **Pemeliharaan**) menampilkan gangguan hasil korelasi. Satu alarm tingkat ODP, RK, PON, atau OLT menggantikan banyak alarm ONU di bawahnya. Alarm baru muncul setelah dua siklus poll berturut-turut agar tidak berisik, dan padam setelah dua siklus baik.

Tingkat alarm selalu tertulis di label berikon: **Kritis** (label berisi penuh), **Mayor** (label berwarna muda), **Minor** dan **Info**. Di atas daftar tertulis jumlah alarm per tingkat dan berapa yang belum di-ack. Saring daftar dengan **Lingkup**, **Tingkat**, **Jenis**, dan **Area**; **Hapus filter** mengembalikan semuanya. Alarm induk punya tombol panah **Buka alarm di bawahnya** untuk melihat alarm ONU di bawahnya.

Tindakan untuk alarm:

1. Buka alarm untuk melihat pelanggan terdampak dan keterangannya.
2. Tekan **Ack alarm**, isi **Catatan** (misalnya "teknisi sudah berangkat" atau "menunggu listrik PLN pulih"), lalu tekan **Ack alarm** di bawah jendela. Alarm tetap terbuka sampai pulih; ack hanya menandai bahwa sudah ditangani.
3. Untuk gangguan yang perlu ke lokasi, buat work order **Gangguan** (**Work Order > Buat WO**) atau dari tiket (**Buat WO gangguan**).
4. Untuk pekerjaan terencana, buka tab **Pemeliharaan** di halaman Alarm dan jadwalkan jendela pemeliharaan (maksimal 14 hari; isi **Jenis lingkup**, **Mulai**, **Selesai**, **Alasan**). Selama berlaku, alarm di lingkup itu dan di bawahnya tidak membuat tiket dan tidak diumumkan ke grup NOC. Jadwal bertanda **Terjadwal** atau **Sedang berlaku**; **Batalkan** meminta konfirmasi dahulu.

Tiket otomatis dibuat untuk alarm ODP, RK, PON, dan OLT yang bertahan 5 menit (satu per gangguan). ONU tunggal tidak dibuatkan tiket otomatis, dan tiket tidak ditutup otomatis saat pulih; tutup sendiri setelah dicek. Alarm **dying gasp** umumnya listrik pelanggan padam, bukan putus kabel.

## Provisioning ONU

Menu **Provisioning ONU** punya empat tab: **Antrean PSB**, **Rotasi password PPPoE** (hanya tampil pada mode password unik), **Riwayat aksi OLT**, dan **OLT & mode**. Semua perubahan ke OLT dry-run sampai owner mengaktifkan live.

### Mendaftarkan ONU untuk PSB

Syarat: teknisi sudah mengisi **Registrasi ONT** (SN, model) di work order PSB, layanan sudah punya password PPPoE (password bersama yang diisi owner/super admin di Pengaturan > Password PPPoE, atau password buatan sistem pada mode unik), dan layanan terhubung ke area yang punya port PON.

1. Buka tab **Antrean PSB**. Daftar menampilkan **Work order**, **Pelanggan**, **PON / OLT**, **SN (tahap 1)**, dan **Aksi terakhir**.
2. Tekan **Proses** pada baris pelanggan. Tombol nonaktif (tidak bisa ditekan) bila OLT atau password PPPoE belum ada; alasannya tertulis tepat di bawah tombol.
3. Di jendela **Daftarkan ONU**: tekan **Scan ONU baru** untuk membaca OLT (hanya baca) dan menampilkan ONU yang belum terdaftar di PON itu. Pilih **SN ONU** yang sesuai. Bila tidak ada, pastikan ONU menyala dan terhubung.
4. Isi **Nomor ONU di PON (1-128)** (otomatis terisi nomor kosong berikutnya hasil scan) lalu periksa pratinjau perintah. Password PPPoE disamarkan di pratinjau.
5. Tekan **Simulasikan provisioning** (OLT dalam mode simulasi) atau **Jalankan ke OLT (LIVE)** (OLT live; tombol merah dan meminta konfirmasi yang menyebut mode dan nama OLT). Strip mode di atas jendela menulis mode efektif OLT. Aksi diantrekan ke worker; sistem memverifikasi SN yang terbaca di OLT sebelum menulis apa pun, lalu membaca ulang hasilnya. Pada mode live, konfigurasi OLT disimpan dengan `write` di akhir.
6. Jendela hasil menampilkan **Keluaran OLT**, penanda mode (**Simulasi** atau **LIVE**), dan "Terverifikasi di OLT" bila berhasil. Tekan **Selesai**.

Aset ONU di inventaris tertaut otomatis ke layanan saat work order PSB, pindah, atau ganti perangkat **divalidasi**. Penautan manual lewat Inventaris hanya perlu untuk provisioning tanpa work order. Redaman dari OLT mengisi **Redaman ONU** di work order hanya bila teknisi belum mengisinya.

Perintah yang boleh dikirim ke OLT dibatasi daftar putih; OLT tidak pernah dihapus konfigurasinya atau di-reload.

### Rotasi password PPPoE

> Pada mode **password bersama** (bawaan, keputusan pemilik) tab ini dan tombol rotasi di profil pelanggan **tidak tersedia**, dan API-nya menolak dengan 409: semua pelanggan, termasuk pemasangan baru, memakai satu password yang sama. Bagian di bawah hanya berlaku bila mode dikembalikan ke **password unik**. Saat mode beralih ke bersama, rotasi yang ONU-nya belum tersentuh (menunggu/gagal) dibatalkan otomatis; rotasi yang ONU-nya sudah atau mungkin berubah tetap terbuka dan boleh diulang sampai selesai.

Pelanggan hasil migrasi masih memakai password lama yang sama sampai dirotasi. Rotasi dilakukan satu per satu, tidak ada rotasi massal otomatis.

1. Tab **Rotasi password PPPoE**: pilih **Belum dirotasi** atau **Semua layanan**; cari lewat ID, nama, atau username.
2. Tekan **Rotasi** pada baris layanan, baca peringatan di jendela **Rotasi password PPPoE?**, lalu **Mulai rotasi (LIVE)** atau **Simulasikan rotasi** (label mengikuti mode OLT dan router).
3. Urutannya selalu **ONU dulu, router kemudian**: password baru dipasang dan diverifikasi di ONU, baru router MikroTik disusulkan. Bila ONU sudah berganti tetapi router belum, pelanggan bisa offline sampai langkah router selesai.
4. Rotasi nyata hanya berjalan bila OLT dan router sama-sama live; selain itu disimulasikan.
5. Bila hasil langkah ONU tidak terverifikasi, rotasi berstatus belum pasti dan muncul tombol **Tangani**. Periksa ONU, lalu ulangi langkah ONU (password yang sama). Rotasi ini tidak bisa dibatalkan.

### Riwayat aksi dan mode OLT

- **Riwayat aksi OLT**: semua aksi, hasil, dan keluaran. Aksi yang macet (berjalan lebih dari 5 menit tanpa hasil atau antre lebih dari 15 menit) disapu otomatis oleh sistem dan ditandai gagal; aksi tulis tidak dikirim ulang (periksa ONU di OLT dulu), aksi baca dicoba ulang otomatis hingga 6 kali.
- **OLT & mode**: **Tes koneksi** ke OLT, dan saklar live per OLT (**Aktifkan live** atau **Matikan live**). **Aktifkan live** adalah tombol bahaya dan meminta konfirmasi dahulu; **Matikan live** langsung berlaku. Di bawahnya tertulis mode efektif, saklar OLT ini, dan saklar global OLT ZTE. Saklar ini hanya bisa diubah owner atau super admin, setelah uji dengan satu ONU; tindakan tercatat di audit. Dry-run global di Pengaturan (OLT ZTE) selalu menang dan merupakan satu-satunya saklar dry-run global untuk OLT; tidak ada lagi mode uji terpisah di kartu Provisioning ONU.

## Aksi ONU dari profil pelanggan

Pada kartu ONU di profil pelanggan (tab **Layanan**): **Detail & redaman** (baca-saja dari OLT), **Reboot ONU** (pelanggan offline beberapa menit), **Ganti WiFi** (isi SSID baru dan password 8-63 karakter; kosongkan yang tidak diubah), dan **Hapus ONU** (hanya dari work order cabut layanan yang sedang berjalan). Semua mengikuti mode dry-run atau live OLT: tombol di jendela bertuliskan, misalnya, **Reboot ONU (LIVE)** saat OLT live dan **Simulasikan reboot** saat simulasi.

SSID hotspot mengikuti pola `OMVI-` diikuti nomor WhatsApp admin di **Pengaturan > Perusahaan**; bila nomor kosong, SSID hanya `OMVI` dengan peringatan.

## Router MikroTik

Menu **Router MikroTik**: tambah dan ubah router PPPoE yang dipakai untuk isolir, buka isolir, dan sinkron secret.

1. **Tambah router**: isi **Nama router**, **Host / IP**, **Port API**, **Username API** (akun khusus ERP), password, dan **Pakai TLS (api-ssl)** (disarankan, port 8729). Isi **Sidik jari SHA-256 sertifikat** bila sertifikat self-signed.
2. Tekan **Tes koneksi**; muncul "Router ... terhubung" atau pesan galat.
3. **Izinkan mode live** hanya diputuskan owner, setelah prasyarat di `docs/mikrotik.md` selesai (profil `ISOLIR` ada di router dan diuji dengan satu pelanggan percobaan).

Sistem hanya mengubah secret PPPoE bertanda `omvi:<kode>`, membaca ulang untuk verifikasi setiap tulisan, dan tidak pernah menyentuh alamat IP, rute, firewall, atau antarmuka. Batas tulis 60 perintah per menit per router.

### Rekonsiliasi MikroTik

Membandingkan secret dan sesi PPPoE di router dengan layanan di ERP.

1. Pilih router di **Router**, tekan **Baca router** (hanya membaca `/ppp/secret` dan `/ppp/active`).
2. Lihat **Temuan**: secret yang tidak punya layanan, layanan yang tidak punya secret, selisih profil atau status, dan seterusnya. Filter lewat jenis temuan.
3. **Adopsi secret** (tombol per baris, untuk NOC dan super admin) menautkan secret hasil migrasi ke ERP setelah pratinjau selisih. Tidak ada adopsi massal.
4. Setelah perbaikan dijalankan worker, tekan **Baca router** lagi untuk memeriksa hasilnya.

## Password PPPoE pelanggan

NOC boleh melihat password PPPoE layanan (pada mode password bersama: password bersama itu):

1. Buka profil pelanggan, tab **Layanan**, kartu layanan, lalu tombol **Password PPPoE** (dialog **Password PPPoE**).
2. Tekan **Lihat password**. Setiap pembukaan tercatat di audit (siapa dan kapan), dan password tersembunyi otomatis setelah 30 detik atau lewat **Sembunyikan**.
3. Pada mode password unik, pelanggan hasil migrasi menampilkan "Password lama (belum dirotasi)". Pada mode bersama, layanan tanpa password tersimpan menampilkan "Belum ada password tersimpan"; owner/super admin mengisi password bersama di Pengaturan.
4. Pasang `only-one=yes` di semua profil PPP MikroTik (termasuk ISOLIR) supaya satu username tidak bisa login dua kali; ini mitigasi risiko password bersama.

Jangan mengirim password lewat grup WhatsApp umum.

## Perangkat ACS dan hotspot

- **Perangkat ACS** (TR-069/GenieACS) bersifat opsional dan masih mati; tab **Semua perangkat**, **Belum tertaut**, **Inform basi**, **Tertaut**. Aksi tulis (reboot, WiFi) mati sampai owner mengaktifkannya; ganti WiFi tetap lewat OLT.
- **Voucher Hotspot**: tab **Voucher**, **Batch**, **Profil & harga** (admin dan NOC), dan **Penjualan**. Voucher dikirim ke router oleh worker; selama dry-run belum ada yang masuk ke router, dan voucher yang belum tersinkron tidak boleh dijual.

## Status Server dan reboot

Menu **Status Server** menampilkan backup malam ke NAS, uji restore, dan reboot setelah update kernel. Reboot kernel tidak berjalan sebelum NOC menyetujui:

1. Bila ada reboot tertunda, penanda **Server perlu reboot** muncul di bilah atas, dan Status Server menulis "Menunggu persetujuan NOC".
2. NOC memeriksa waktu (jendela reboot bawaan pukul 02:30 WIB selama 150 menit, ditunda saat backup berjalan) dan menekan **Setujui reboot**.
3. Server reboot otomatis di jendela itu. ERP, peta, dan antrean WhatsApp berhenti beberapa menit; internet pelanggan tidak ikut terputus.
4. Persetujuan bisa dibatalkan dari Status Server sebelum jendela reboot dimulai.

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Halaman NOC kosong | Poller mati (bawaan) atau data basi. Minta owner mengaktifkan Poller NOC setelah verifikasi SNMP. |
| Tertulis "Pembaruan tertunda" di bawah judul NOC | Angka di halaman sudah lama. Tekan **Perbarui sekarang**; bila tetap tertunda, periksa koneksi ke server dan **Detak poller**. |
| Tombol **Proses** di Antrean PSB nonaktif | OLT belum diisi untuk area, atau layanan belum punya password PPPoE (password bersama belum diisi di Pengaturan > Password PPPoE). |
| Scan ONU baru tidak menemukan apa-apa | ONU belum menyala atau belum terhubung ke PON yang benar; cek kabel dan redaman. |
| Aksi OLT tetap "dry-run" | Normal sampai owner menyalakan live (pengaturan global dan saklar per OLT). |
| Pelanggan sudah bayar tetapi masih isolir | Router dry-run atau perintah gagal; lihat **Riwayat isolir** di profil, lalu **Buka isolir** atau **Sinkron secret**. |
| Banyak alarm ONU sekaligus | Biasanya satu alarm ODP, RK, atau PON; tangani alarm induknya. |
