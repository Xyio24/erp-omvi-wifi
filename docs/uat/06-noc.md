# UAT 06: NOC

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran NOC)

NOC memantau jaringan, menangani alarm, menjalankan provisioning ONU (dry-run selama UAT), dan menyetujui reboot server setelah update kernel.
NOC **tidak** melihat nominal uang. Aturan keselamatan di [README.md](README.md): jangan menyalakan mode live router/OLT; poller NOC hanya
diaktifkan bila OID SNMP sudah diverifikasi ([../noc-verifikasi-snmp.md](../noc-verifikasi-snmp.md)).

Tanda: `[ ] Lulus` / `[ ] Gagal`.

## A. Dasbor NOC

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Masuk, buka **NOC** | Halaman terbuka; bila poller nonaktif tampil "Poller NOC nonaktif" (bukan galat) | [ ] Lulus [ ] Gagal | |
| A2 | Baca pita **Kondisi jaringan** paling atas | Tanpa alarm mayor/kritis: "Normal: ... dari ... ONU online". Bila ada: jumlah gangguan aktif dan pelanggan terdampak; menekan pita membuka halaman Alarm | [ ] Lulus [ ] Gagal | |
| A3 | Bila poller aktif: baca angka **ONU online**, **ONU bermasalah**, **PPPoE online**, **PPPoE offline**, batang **Status ONU**, dan kolom **Kesehatan** di tabel **Perangkat** | Angka masuk akal dibanding kenyataan; setiap status di batang juga tertulis di daftar di bawahnya; OLT dan MikroTik berstatus **Normal** | [ ] Lulus [ ] Gagal | |
| A4 | Tabel **ONU bermasalah (redaman)** | Pelanggan dengan RX di luar ambang atau turun dari baseline tampil beserta **Selisih** dan **Status** tertulis (Peringatan, Kritis, Terlalu kuat) | [ ] Lulus [ ] Gagal | |
| A5 | Tekan **Grafik** di satu baris ONU bermasalah, lalu **Tutup grafik** | Grafik pelanggan itu terbuka di bawah tabel dan tertutup lagi; bisa dilakukan dengan keyboard (Tab lalu Enter) | [ ] Lulus [ ] Gagal | |
| A6 | **Perubahan status ONU (24 jam terakhir)** | Daftar perpindahan status (lama, lalu baru) terbaru di atas | [ ] Lulus [ ] Gagal | |
| A7 | Matikan Wi-Fi/jaringan laptop sebentar di halaman NOC (sekitar 1,5 menit), lalu nyalakan lagi | Angka tetap tampil; di bawah judul muncul "Pembaruan tertunda, data terakhir pukul ..."; **Perbarui sekarang** menghilangkannya setelah jaringan kembali | [ ] Lulus [ ] Gagal | |
| A8 | Buka profil pelanggan > tab **Jaringan** | Kartu **Alarm jaringan**, grafik redaman (pita ambang bertuliskan), traffic (**Unduh**/**Unggah**), dan linimasa status ONU tampil (bila ada data); tombol **Tabel** menampilkan angka yang sama | [ ] Lulus [ ] Gagal | |
| A9 | **Traffic live**: tekan **Mulai**, tunggu beberapa detik, tekan **Jeda** | Status berganti Menyambung, Berjalan, lalu Dijeda; selama berjalan tampil "Berhenti otomatis dalam m:dd" yang menghitung mundur | [ ] Lulus [ ] Gagal | |
| A10 | Dasbor/halaman NOC | Tidak ada nominal uang (pendapatan, kas) yang tampil untuk NOC | [ ] Lulus [ ] Gagal | |

## B. Alarm

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | Buka **Alarm** | Daftar **Aktif** dan **Riwayat** tampil; filter berlabel **Lingkup**, **Tingkat**, **Jenis**, **Area** bekerja; **Hapus filter** mengembalikan daftar; tingkat tertulis di label (**Kritis** berisi penuh, **Mayor** berwarna muda) | [ ] Lulus [ ] Gagal | |
| B2 | Bila ada alarm uji (atau simulasi dari lingkungan uji): buka **Detail alarm** | Mulai, durasi, **Pelanggan terdampak**, dan tiket tertaut tampil | [ ] Lulus [ ] Gagal | |
| B3 | Klik **Ack alarm** dengan catatan | Alarm bertanda **Sudah di-ack**; detail menulis nama dan waktu ack | [ ] Lulus [ ] Gagal | |
| B4 | Alarm induk (mis. ODP) | Alarm ONU di bawahnya disembunyikan dari daftar utama; bisa dibuka lewat **Buka alarm di bawahnya** | [ ] Lulus [ ] Gagal | |
| B5 | **Jadwalkan pemeliharaan** untuk satu ODP (maks. 14 hari) dengan alasan | Pemeliharaan **Terjadwal** (atau **Sedang berlaku**); alarm pada lingkup itu ditekan selama jadwal; **Batalkan** meminta konfirmasi lalu menghapus jadwal | [ ] Lulus [ ] Gagal | |
| B6 | Alarm yang pulih | Pindah ke **Riwayat**; pesan **ALARM_NOC_PULIH** terbentuk untuk grup NOC | [ ] Lulus [ ] Gagal | |
| B7 | Cek **Pesan WhatsApp** | Pesan **ALARM_NOC** otomatis ke grup NOC hanya terkirim bila WhatsApp otomatis dinyalakan (template ini hanya otomatis); selama UAT mode manual: pesan menunggu | [ ] Lulus [ ] Gagal | |

## C. Provisioning ONU (dry-run)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | Buka **Provisioning ONU** | Bagian **OLT & mode**, **Antrean PSB**, **Riwayat aksi OLT** tampil; mode OLT: dry-run | [ ] Lulus [ ] Gagal | |
| C2 | **Antrean PSB**: pilih WO PSB uji yang menunggu registrasi ONU | Daftar menampilkan SN dari form teknisi (tahap 1) dan PON/OLT | [ ] Lulus [ ] Gagal | |
| C3 | Jalankan provisioning (pratinjau perintah) | Pratinjau menampilkan perintah OLT yang akan dikirim (allow-list; diakhiri `write`); **password tersamarkan**; tidak ada perintah erase/reload | [ ] Lulus [ ] Gagal | |
| C4 | Kirim (dry-run) | Riwayat aksi OLT mencatat **dry-run**; OLT tidak diubah; ONU tidak muncul di OLT | [ ] Lulus [ ] Gagal | |
| C5 | Coba memakai SN yang tidak sama dengan SN di WO | Ditolak (SN yang diharapkan diverifikasi sebelum menulis) | [ ] Lulus [ ] Gagal | |
| C6 | Tombol **Aktifkan live** | NOC tidak boleh menyalakan live (hanya owner/super admin); jangan dinyalakan | [ ] Lulus [ ] Gagal | |
| C7 | **Rotasi password PPPoE** (hanya mode password unik; pada mode bersama tab ini tidak ada, lewati): pilih layanan uji yang belum dirotasi | Pratinjau: ONU dahulu, lalu router; status akhir bisa "dry-run"; password lama dan baru disamarkan sampai dibuka | [ ] Lulus [ ] Gagal | |
| C8 | Buka pratinjau dengan **Password** tampil | NOC boleh membuka password (tercatat di audit) | [ ] Lulus [ ] Gagal | |

## D. Aksi ONU dari profil pelanggan (dry-run)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| D1 | Profil pelanggan uji > **Reboot ONU** | Konfirmasi; hasil dry-run di riwayat aksi OLT | [ ] Lulus [ ] Gagal | |
| D2 | **Ganti WiFi** (SSID/password) | Validasi: password WiFi 8 karakter atau lebih; hasil dry-run | [ ] Lulus [ ] Gagal | |
| D3 | SSID hotspot | Berbentuk `OMVI-<nomor WhatsApp admin>`; berubah bila nomor admin di Pengaturan diubah | [ ] Lulus [ ] Gagal | |

## E. Router MikroTik dan rekonsiliasi (hanya baca)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| E1 | **Router MikroTik**: lihat daftar | Router, TLS, sidik jari, dan mode live tampil; password tidak tampil | [ ] Lulus [ ] Gagal | |
| E2 | **Rekonsiliasi MikroTik**: pilih router | Daftar perbedaan secret PPPoE vs ERP tampil (tanpa perubahan ke router) | [ ] Lulus [ ] Gagal | |
| E3 | Profil pelanggan > **Isolir sekarang** | Riwayat isolir mencatat dry-run; NOC boleh menjalankan aksi jaringan | [ ] Lulus [ ] Gagal | |

## F. Perangkat ACS (opsional)

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| F1 | Buka **Perangkat ACS** | Bila ACS nonaktif: tampil kosong tanpa galat; bila aktif: daftar perangkat dan **Inform terakhir** | [ ] Lulus [ ] Gagal | |
| F2 | **Tautkan perangkat ke layanan** | Perangkat tertaut ke layanan; **Lepas tautan** membatalkan | [ ] Lulus [ ] Gagal | |
| F3 | Tugas tulis | Berlabel **Tugas tulis dry-run** selama liveWrites mati | [ ] Lulus [ ] Gagal | |

## G. Tiket, WO gangguan, dan inbox

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| G1 | **Tiket**: buka tiket yang berasal dari alarm | Saluran **Alarm**; ada tautan ke alarm | [ ] Lulus [ ] Gagal | |
| G2 | **Work Order** > **Buat work order** | NOC hanya boleh membuat WO jenis **Gangguan** | [ ] Lulus [ ] Gagal | |
| G3 | **Inbox WhatsApp** | NOC boleh membaca dan membalas | [ ] Lulus [ ] Gagal | |

## H. Status server dan reboot

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| H1 | Buka **Status Server** | Backup malam, uji restore, dan reboot tampil | [ ] Lulus [ ] Gagal | |
| H2 | Bila ada permintaan reboot (chip kuning "Server perlu reboot" di bilah atas): baca paket pemicu dan jendela waktu | Tombol **Setujui reboot malam ini** hanya untuk NOC/owner/super admin; admin hanya melihat | [ ] Lulus [ ] Gagal | |
| H3 | **Jangan** menyetujui reboot di server produksi selama UAT (server benar-benar restart). Uji setujui/batalkan hanya di server uji | Di server uji: status berpindah Disetujui lalu kembali Menunggu; tercatat di audit. Di produksi: tulis "N/A" | [ ] Lulus [ ] Gagal | |

## Hasil

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________
