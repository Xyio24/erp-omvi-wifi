# Panduan Owner

Untuk peran **Owner**. Owner selalu lolos setiap pemeriksaan peran dan satu-satunya yang boleh memberi atau mencabut peran Owner dan Super Admin. Panduan ini berfokus pada memantau bisnis, memutuskan hal penting, dan menyalakan fitur yang masih dimatikan. Tugas detail harian ada di panduan [Admin / CS](admin-cs.md), [Kasir](kasir.md), [NOC](noc.md), dan [Super Admin](super-admin.md); owner melihat semua panduan di menu Bantuan.

## Keadaan saat ini (bawaan sistem)

Selama keputusan di bawah belum Anda ubah, sistem berjalan seperti ini:

| Hal | Keadaan saat ini | Di mana mengubahnya |
|---|---|---|
| Kirim WhatsApp otomatis | Mati selama parallel run (pesan menunggu dikirim manual); **menyala sejak H0** untuk semua template | Pengaturan > WhatsApp (WAHA), **Aktifkan kirim otomatis**, plus status per template |
| Isolir pelanggan | Manual; job harian hanya menghitung kandidat | Pengaturan > Isolir, **Mode isolir** |
| Perintah ke router MikroTik | Dry-run (hanya dicatat) | Pengaturan > MikroTik, dan **Izinkan mode live** per router |
| Perintah ke OLT ZTE | Dry-run (hanya dicatat) | Pengaturan > OLT ZTE dan Provisioning ONU, dan saklar live per OLT |
| Poller NOC (pemantauan SNMP) | Mati | Pengaturan > Poller NOC |
| Fee PSB, fee AE, cashback | 0 (tidak dicatat) | Pengaturan > Fee & cashback |
| Payment gateway (QRIS atau VA) | Tidak dipakai | Pengaturan > Payment gateway (QRIS / virtual account) |
| Portal pelanggan | Mati | Pengaturan > Portal pelanggan |
| Balasan otomatis WhatsApp | Mati (tetap mati walau kirim otomatis menyala) | Pengaturan > Kotak Masuk WhatsApp |
| Persetujuan RAB oleh Admin | Tidak boleh (batas Rp0); hanya Anda dan super admin | Pengaturan > Inventaris (persetujuan RAB) |
| Siklus tagihan | 30 hari, prabayar bergulir | Pengaturan > Siklus tagihan |
| Validasi work order | Hanya super admin dan owner | Pengaturan > Work order |
| GenieACS (TR-069) | Opsional, mati | Pengaturan > GenieACS (TR-069) untuk ONT |

Daftar pertanyaan yang menunggu keputusan owner ada di berkas `ROADMAP.md` bagian "Butuh keputusan Anda"; kolom "Sementara dipakai" di sana adalah perilaku yang sedang berlaku.

## Memantau bisnis setiap hari

### Dashboard

Menu **Dashboard** (pembagian bulan mengikuti zona waktu Asia/Jakarta) menampilkan, sesuai hak akses owner, semua bagian: pelanggan (aktif, isolir, baru, berhenti), pendapatan dan MRR, tunggakan, saldo kas dan laba, kinerja teknisi, serta jaringan (ONU, PPPoE, grafik traffic live). Tiap peran lain hanya melihat bagiannya (kasir tanpa laba dan saldo kas; NOC tanpa nominal uang).

### Laporan

Menu **Laporan** berisi enam kelompok: **Pendapatan**, **Piutang & umur tunggakan**, **Pelanggan**, **Operasional**, **Keuangan**, dan **Inventaris**. Pilih periode (bulan penuh), lihat tabel dan grafik, lalu ekspor CSV atau XLSX; setiap ekspor tercatat di audit. Tunggakan dihitung satu periode harga paket per layanan, bukan akumulasi bulan yang terlewat.

### Keuangan

**Keuangan** memuat **Ringkasan**, **Buku Kas**, **Transfer** antar akun kas, **Kategori**, **Fee & Cashback**, **Kasbon**, **Pembayaran Online**, dan **Laporan**. Kasbon adalah piutang pegawai; yang menjadi beban hanya potongan dari fee.

### Hal yang perlu dicek rutin

- **Penagihan**: jumlah kandidat isolir, reminder hari ini, dan kandidat cabut (isolir lebih dari 3 bulan).
- **Menunggu Validasi**: antrean work order yang belum divalidasi; yang menumpuk menunda aktivasi dan pendapatan pasang baru.
- **Tiket**: lencana angka di menu menunjukkan tiket berjalan, merah bila ada yang terlambat (melewati SLA).
- **Alarm**: lencana alarm akar yang aktif.
- **Status Server**: backup malam ke NAS, uji restore, dan reboot yang menunggu persetujuan NOC.

## Keputusan dan tanggung jawab owner

### Mengelola akun

Di **Pegawai & Akses**: tambah pegawai, beri peran (satu orang boleh banyak peran), dan buat login. Hanya owner yang boleh memberi atau mencabut peran **Owner** dan **Super Admin**. Cabut akses pegawai yang berhenti dengan menonaktifkannya dan menghapus perannya.

### Data pribadi

- NIK dan isi foto KTP hanya bisa dilihat owner, super admin, admin, dan kasir.
- Password PPPoE dibuat sistem (unik, terenkripsi) dan hanya dibuka owner, super admin, atau NOC; setiap pembukaan tercatat di audit.
- Pelanggan hasil migrasi masih memakai password PPPoE lama bersama sampai dirotasi satu per satu lewat **Provisioning ONU > Rotasi password PPPoE**. Password baru selalu dipasang ke ONU lebih dulu, baru router.

### Pengaturan penting

Menu **Pengaturan** (hanya owner dan super admin yang dapat mengubah; admin hanya kartu **Cara pembayaran**). Setiap perubahan tercatat di audit. Kartu utama:

- **Perusahaan**: nama, nomor WhatsApp CS, dan **No. WhatsApp admin (untuk SSID hotspot)** dalam format `62812...`. SSID hotspot menjadi `OMVI-` diikuti nomor itu; bila kosong menjadi `OMVI` dengan peringatan.
- **Siklus tagihan**, **Isolir** (mode, toleransi hari, nama profil `ISOLIR`, batas masa isolir), **Reminder jatuh tempo** (H-2 dan H-1 pukul 09:00 WIB), dan **Job harian penagihan**.
- **Cara pembayaran (halaman publik)**: rekening bank atau e-wallet yang tampil di halaman isolir dan cek tagihan. Kosong bawaan; selama kosong pelanggan diminta menghubungi admin.
- **Fee & cashback**: nominal fee PSB, fee AE, dan cashback (bawaan 0).
- **Inventaris (persetujuan RAB)**: **Batas persetujuan Admin (rupiah)**. RAB dengan total sampai batas ini boleh disetujui Admin; di atasnya hanya owner dan super admin. Isi 0 (bawaan) bila semua persetujuan harus lewat Anda. Total dihitung server dari baris RAB.
- **Work order**: grup WhatsApp teknisi dan **Izinkan Admin ikut memvalidasi work order**.
- **Ambang redaman (NOC)**, **Poller NOC**, **Alarm NOC**, **WhatsApp (WAHA)** (batas 200 pesan per hari, jeda 5 sampai 20 detik).

## Menyalakan fitur yang masih mati

Prinsip bersama: nyalakan satu per satu, uji dengan satu pelanggan percobaan, dan ingat bahwa menyalakan kembali dry-run kapan saja menghentikan semua perubahan ke perangkat.

### Kirim otomatis WhatsApp

1. Pastikan layanan WAHA berjalan di server dan sesinya sudah terhubung (kartu status WhatsApp di Pengaturan). Kirim satu pesan percobaan ke nomor uji dari menu **Pesan WhatsApp**.
2. Pada hari H0 (cutover), setelah pesan percobaan berhasil, aktifkan **Aktifkan kirim otomatis** untuk semua template sekaligus. Mode tiap template (otomatis atau manual) tetap diatur di menu **Template Pesan**; pesan alarm NOC memang hanya otomatis. Balasan otomatis kata kunci Inbox tetap mati.
3. **Pesan Ditahan yang basi dibatalkan, bukan dikirim.** Saat Anda menyimpan dengan kirim otomatis berubah dari mati ke nyala, sistem membatalkan pesan Ditahan yang menunggu lebih dari 24 jam, reminder yang tagihannya sudah dibayar, dan pemberitahuan isolir untuk pelanggan yang sudah tidak terisolir. Setelah menyimpan muncul pemberitahuan jumlah pesan yang dibatalkan (alasan "basi saat kirim otomatis dinyalakan", tercatat di audit). Pesan Ditahan yang masih segar ikut terkirim.
4. Awasi menu **Pesan WhatsApp** pada hari pertama (batas 200 pesan per hari). Bila ada yang janggal, matikan kembali **Aktifkan kirim otomatis**: pesan baru kembali Ditahan.
5. Pesan reminder untuk pelanggan yang jatuh tempo **hari ini** memakai template **REMINDER_H0** (jatuh tempo hari ini); H-1 memakai REMINDER_H1 dan H-2 atau lebih memakai REMINDER_H2. Template baru ini muncul di **Template Pesan** setelah seed dijalankan saat update; teks yang sudah Anda ubah tidak pernah ditimpa.

### Router MikroTik live

Prasyarat (`docs/mikrotik.md`): akun API khusus ERP di router dan sertifikat api-ssl (port 8729), sidik jari sertifikat dicatat, profil `ISOLIR` ada di router, dan dry-run sudah diuji.

1. Di **Router MikroTik**, buka router lalu centang **Izinkan mode live**.
2. Di **Pengaturan > MikroTik**, matikan **Mode uji (dry-run)** dan konfirmasi peringatan.
3. Uji dengan satu pelanggan percobaan: isolir, lalu buka isolir. Periksa hasilnya di **Rekonsiliasi MikroTik** dan **Riwayat isolir** pelanggan.

Sistem hanya menyentuh secret PPPoE bertanda ERP, memverifikasi setiap tulisan, dan tidak pernah mengubah alamat IP, rute, firewall, atau antarmuka. Untuk berhenti seketika, nyalakan kembali dry-run.

### OLT live

1. Uji **Tes koneksi** di **Provisioning ONU > OLT & mode**.
2. Matikan dry-run di **Pengaturan > OLT ZTE** dan **Pengaturan > Provisioning ONU**.
3. Nyalakan live untuk OLT yang bersangkutan (**Aktifkan live**; tercatat di audit).
4. Mulai dari satu ONU uji. Sintaks perintah untuk ganti WiFi, reboot ONU, dan baca konfigurasi belum diverifikasi di OLT sungguhan; konfigurasi disimpan dengan `write` setelah provisioning.

### Mode isolir otomatis

Ubah **Mode isolir** ke **Otomatis** hanya bila siap: setelah itu job harian mengisolir kandidat tanpa menunggu admin (layanan yang ditunda dan FASUM tetap dilewati; **Toleransi sebelum isolir otomatis (hari)** menambah jeda). Selama Manual, hanya admin yang mengisolir lewat **Isolir terpilih**.

### Poller NOC dan alarm

Aktifkan **Poller NOC** setelah NOC memverifikasi OID SNMP (`docs/noc-verifikasi-snmp.md`). Mesin alarm baru bekerja bila poller aktif. Notifikasi alarm ke grup WhatsApp NOC butuh Chat ID grup diisi di **Pesan WhatsApp > Grup tujuan**.

### Payment gateway dan portal pelanggan

Gateway (Midtrans atau Xendit) dan portal pelanggan mati sampai Anda memilih penyedia, mengisi kunci, dan memilih akun kas penerima di **Pengaturan**. Simulator hanya untuk uji dan ditolak di produksi. Refund dilakukan manual lewat dashboard penyedia.

## Go-live

Daftar periksa sebelum cutover dari spreadsheet (lihat juga `docs/deploy.md` dan `docs/parallel-run.md`):

- [ ] Sidik jari sertifikat router dicatat dan live per router diaktifkan oleh Anda.
- [ ] Profil `ISOLIR` ada di router dan diuji dengan satu pelanggan percobaan.
- [ ] Alamat IP Nginx Proxy Manager diisi di `.env.production`.
- [ ] Tujuan backup NAS diisi dan uji restore berhasil.
- [ ] Rekening di **Cara pembayaran** diisi bila halaman cek tagihan dibuka ke publik.
- [ ] Nomor WhatsApp admin diisi di **Perusahaan**.
- [ ] Paralel run dengan spreadsheet: kasir mencatat pembayaran di ERP, hasil dibandingkan dengan perintah `compare` migrasi.

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Menu Dashboard kosong atau berhenti | Cek **Status Server**; mungkin server baru reboot. Hubungi pengelola server. |
| Pelanggan terisolir setelah bayar | Router dry-run atau perintah gagal; lihat profil pelanggan, **Riwayat**. |
| Angka laporan berbeda dari spreadsheet lama | Tunggakan satu periode per layanan; pembayaran migrasi tidak bisa dibatalkan dari ERP. |
| Staf tidak bisa mengakses menu tertentu | Periksa peran di **Pegawai & Akses**; menu menyesuaikan peran. |
