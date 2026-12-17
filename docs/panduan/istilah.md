# Istilah dan singkatan

Daftar istilah yang muncul di OMVI ERP, diurutkan menurut huruf.

## A

**ACS (Perangkat ACS)**: server yang mengelola ONT lewat protokol TR-069 (GenieACS). Menu **Perangkat ACS** hanya baca/uji; fitur ini opsional dan masih mati.

**AE (Account Executive)**: sebutan lain untuk sales yang membawa calon pelanggan. Peran **Sales / AE** di ERP.

**Alarm**: gangguan jaringan hasil korelasi poller NOC. Satu alarm tingkat ODP, RK, PON, atau OLT menggantikan puluhan alarm ONU di bawahnya. Menu **Alarm**.

**Audit log**: catatan siapa mengubah apa dan kapan. Setiap perubahan data di ERP masuk ke sini.

## B

**Backdate**: mencatat sesuatu dengan tanggal yang sudah lewat. Pembayaran pertama PSB dicatat bertanggal pasang, bukan tanggal validasi.

**Buku Kas**: catatan uang masuk dan keluar per akun kas di menu **Keuangan**.

## C

**Cashback**: potongan atau hadiah untuk pelanggan program tertentu. Nominal bawaan 0 sampai diisi di **Pengaturan > Fee & cashback**.

**Cek coverage**: pengecekan apakah rumah calon pelanggan terjangkau ODP yang masih punya port kosong (radius bawaan 250 meter, garis lurus).

## D

**Dismantle (cabut layanan)**: jenis work order untuk mencabut layanan dan mengambil ONT.

**Drop cable**: kabel dari ODP ke rumah pelanggan.

**Dry-run dan live**: lihat bagian **Dry-run / live** di bawah.

**Dying gasp**: sinyal terakhir ONU saat listrik di rumah pelanggan padam. Alarm ini biasanya bukan kerusakan jaringan.

## F

**FASUM (fasilitas umum)**: layanan milik fasilitas umum (mis. balai warga) yang tidak ditagih. FASUM tidak punya jatuh tempo, tidak masuk kandidat isolir, dan tidak bisa ditunda isolirnya. Status FASUM tetap FASUM.

**Fee**: imbalan teknisi (fee PSB) dan sales (fee AE) per pemasangan. Nominal bawaan 0; fee 0 tidak dicatat.

## G

**GPON**: teknologi serat optik yang dipakai jaringan OMVI. OLT memancarkan sinyal ke banyak ONU lewat splitter pasif.

## H

**Held (ditahan)**: status pesan WhatsApp yang sudah dibuat tetapi tidak dikirim otomatis karena kirim otomatis mati. Pesan ini dikirim manual.

**Hotspot**: WiFi tamu berbasis voucher di VLAN 999. SSID-nya `OMVI-` diikuti nomor WhatsApp admin dari **Pengaturan > Perusahaan**.

## I

**Idempotency-Key**: kunci unik yang dikirim aplikasi bersama permintaan supaya pengiriman ulang (mis. karena sinyal putus) tidak membuat data ganda.

**Isolir**: pembatasan layanan pelanggan yang menunggak. Pelanggan tetap tersambung tetapi hanya bisa membuka halaman pemberitahuan isolir. Di router, profil PPP-nya `ISOLIR`. Status layanan menjadi **Isolir**; buka isolir mengembalikannya menjadi **Aktif**.

**Tunda isolir**: pengecualian sementara per layanan (maksimal 60 hari, alasan wajib) agar layanan tidak masuk kandidat isolir.

## J

**Jatuh tempo**: tanggal layanan harus diperpanjang. Sistem memakai prabayar bergulir: setiap pembayaran menambah satu siklus (bawaan 30 hari) per periode.

## K

**Kandidat isolir**: layanan aktif, bukan FASUM, yang sudah lewat jatuh tempo (ditambah toleransi hari bila diisi) dan tidak sedang ditunda. Menu **Penagihan > Kandidat isolir**.

**Kandidat cabut**: layanan yang sudah terisolir lebih lama dari batas (bawaan 3 bulan). Menu **Penagihan > Kandidat cabut**.

**Kasbon**: pinjaman pegawai yang dipotong dari fee.

**Kuitansi**: bukti pembayaran, dicetak ukuran A5 atau struk 58 mm.

## L

**Lead**: calon pelanggan yang dicatat sales atau admin sebelum dipasang. Status: Baru, Dijadwalkan, Jadi pelanggan, Ditolak, Dibatalkan.

**LOS (Loss of Signal)**: ONU tidak menerima cahaya dari OLT, biasanya kabel putus atau konektor lepas.

## M

**MikroTik**: router PPPoE tempat pelanggan terhubung. ERP mengatur secret PPPoE dan profil isolir di router lewat antrean aman.

**MRR (Monthly Recurring Revenue)**: perkiraan pendapatan berulang per bulan dari layanan aktif.

## N

**NAS**: penyimpanan jaringan di kantor tempat backup malam disimpan.

**NOC (Network Operations Center)**: peran dan menu pemantauan jaringan.

## O

**ODP (Optical Distribution Point)**: kotak distribusi yang membagi serat 1:8 ke rumah pelanggan. Satu ODP punya 8 port.

**OLT**: perangkat pusat GPON (ZTE C320) di kantor atau POP.

**ONT/ONU**: perangkat di rumah pelanggan yang mengubah cahaya menjadi sinyal jaringan (modem ZTE F609, F670L, F672Y, dan seri ZTE lain). Dalam ERP istilahnya dipakai bergantian; ONU adalah sebutan sisi OLT.

## P

**PON**: satu port OLT yang melayani satu area. Satu PON maksimal 128 pelanggan.

**PPPoE**: cara pelanggan login ke internet lewat router. Tiap layanan punya username (sama dengan ID pelanggan) dan password.

**Provisioning**: mendaftarkan ONU baru di OLT dan mengatur konfigurasinya. Menu **Provisioning ONU**.

**PSB (Pasang Sambungan Baru)**: pemasangan pelanggan baru. Jenis work order **Pasang baru (PSB)**.

**PWA (Progressive Web App)**: aplikasi web yang bisa dipasang ke layar utama HP. Aplikasi teknisi (`/teknisi`) adalah PWA yang bisa dipakai tanpa sinyal.

## R

**Redaman**: kekuatan sinyal optik dalam dBm. Makin negatif makin lemah. Contoh bawaan: peringatan bila RX ONU di bawah -25 dBm, kritis di bawah -27 dBm, terlalu kuat di atas -8 dBm.

**RK**: kotak splitter 1:8 di antara OLT dan ODP. Topologi: OLT, PON, splitter 1:2, RK 1 dan RK 2 (masing-masing 1:8), ODP (1:8), pelanggan.

**RAB**: rencana anggaran biaya pengadaan barang; dipakai di menu **Inventaris**.

**RX / TX**: daya terima dan daya kirim optik.

## S

**Secret (PPP secret)**: akun PPPoE di router MikroTik. ERP hanya mengubah secret yang diberi tanda `omvi:<kode>`.

**SLA**: target waktu penyelesaian tiket. Bawaan: Mendesak 4 jam, Tinggi 8 jam, Normal 24 jam, Rendah 72 jam (24 jam sehari).

**SN (Serial Number)**: nomor seri ONT, contoh `ZTEG00000001`.

**SSID**: nama WiFi.

## T

**Template Pesan**: teks WhatsApp yang dipakai sistem, misalnya konfirmasi bayar, reminder, isolir, aktivasi, dan work order.

**Tiket**: catatan keluhan pelanggan yang dilacak sampai selesai, dengan target SLA.

## V

**Validasi**: pemeriksaan super admin atas hasil kerja teknisi. Setelah divalidasi, efeknya (aktivasi layanan, pembayaran pertama, stok, fee) tersimpan sekaligus dan work order ditutup otomatis.

**VLAN**: pemisah jaringan virtual. VLAN 666 untuk PPPoE dan VLAN 999 untuk hotspot (bawaan, bisa diubah di Pengaturan).

**Voucher**: kode WiFi prabayar untuk hotspot.

## W

**WAHA**: layanan pengirim WhatsApp yang disiapkan di server. Kirim otomatis masih mati.

**wa.me**: tautan yang membuka WhatsApp dengan teks sudah terisi, dipakai untuk kirim manual.

**WO (Work Order)**: perintah kerja untuk teknisi. Jenis: Buka area, Bangun RK, Bangun ODP, Pasang baru (PSB), Gangguan, Cabut layanan, Pindah alamat, Ganti perangkat.

## Dry-run / live

Perintah ke perangkat (router MikroTik, OLT ZTE) punya dua mode:

- **Dry-run (uji)**: sistem menyusun dan mencatat perintah, tetapi perangkat tidak diubah. Ini keadaan bawaan. Di aplikasi hasilnya berlabel **Simulasi**.
- **Live**: perintah benar-benar dijalankan, lalu sistem membaca ulang perangkat untuk memastikan hasilnya sesuai. Selama ada perangkat live, penanda **LIVE** tampil di bilah atas (owner, super admin, admin, NOC).

Mode live butuh persetujuan owner dan dua saklar sekaligus. Saklar global ada di **Pengaturan > Jaringan & pengaman > Saklar perangkat live** (satu untuk router MikroTik, satu untuk OLT ZTE, satu untuk tugas tulis GenieACS), dan setiap router atau OLT punya mode live sendiri (router di menu **Router MikroTik**, OLT di **Topologi FTTH**). Bila salah satu saklar masih simulasi, hasilnya simulasi, dan menutup kembali saklar global kapan saja menghentikan semua perubahan ke perangkat. Saat ini semuanya dry-run.
