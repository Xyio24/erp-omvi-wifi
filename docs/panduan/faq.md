# Pertanyaan yang sering muncul (FAQ)

Jawaban singkat untuk masalah umum. Untuk langkah lengkap, buka panduan sesuai peran Anda di menu **Bantuan**.

## Akun dan akses

### Saya lupa password atau tidak bisa masuk

Minta admin, super admin, atau owner mengatur ulang di **Pegawai & Akses**: buka data pegawai Anda dan isi **Password baru** (minimal 8 karakter; password yang terlalu umum ditolak). Akun owner hanya bisa diatur ulang oleh owner sendiri, dan akun super admin oleh owner atau super admin. Tidak ada tautan lupa password di halaman masuk. Bila pesan galat menyebut sesi habis, masuk ulang.

Setelah 5 kali salah password dari satu perangkat dalam 15 menit, atau 20 kali salah untuk satu email dalam satu jam, login ditolak dengan pesan "Terlalu banyak percobaan login" sampai jendela waktunya lewat.

### Menu yang saya cari tidak ada

Menu mengikuti peran. Contoh: kasir tidak melihat Work Order, teknisi tidak melihat Kasir, sales hanya melihat lead miliknya. Menu Template Pesan, Pegawai & Akses, dan Pengaturan hanya untuk admin, NOC, super admin, dan owner. Bila Anda merasa perlu akses tambahan, minta admin menambahkan peran di **Pegawai & Akses**.

### Mengapa NIK atau foto KTP tidak terlihat

Hanya owner, super admin, admin, dan kasir yang boleh melihat NIK dan isi foto KTP. Teknisi, NOC, dan sales tidak.

### Siapa yang boleh melihat password PPPoE pelanggan

Owner, super admin, dan NOC, dan setiap pembukaan tercatat di audit. Admin tidak bisa melihatnya. Karena semua pelanggan memakai satu password bersama, yang dilihat adalah password bersama itu.

## WhatsApp

### Pesan WhatsApp tidak terkirim sendiri

Saat ini kirim otomatis dimatikan. Sistem membuat teks pesan dan menaruhnya sebagai pesan menunggu. Kirim manual: tekan **Buka WhatsApp** (teks sudah terisi) atau **Salin**, kirim, lalu **Tandai terkirim**. Semua pesan ada di menu **Pesan WhatsApp**.

### Kata "held" atau "ditahan" di pesan artinya apa

Pesan sudah dibuat tetapi sengaja tidak dikirim otomatis karena kirim otomatis mati. Tetap bisa dikirim manual.

### Pelanggan membalas WhatsApp, di mana saya melihatnya

Di **Inbox WhatsApp**. Balasan otomatis (kata kunci tagihan atau gangguan) saat ini mati; staf membalas manual.

## Pembayaran dan tagihan

### Pelanggan sudah bayar tetapi internet masih mati

1. Pastikan pembayaran tercatat di **Kasir > Riwayat pembayaran** dan statusnya sah.
2. Buka profil pelanggan, tab **Riwayat**, bagian **Riwayat isolir**: apakah perintah buka isolir tercatat dan hasilnya?
3. Saat ini router masih dry-run (perintah hanya dicatat), jadi buka isolir di router belum benar-benar terjadi sampai owner menyalakan mode live. Hubungi NOC.

### Salah mencatat pembayaran

Pembayaran tidak dihapus. Minta admin membatalkannya di **Kasir > Riwayat pembayaran** (tombol **Batalkan**, alasan wajib), lalu catat ulang yang benar. Pembatalan hanya bisa untuk pembayaran terakhir layanan itu dan bukan hasil migrasi.

### Kapan pelanggan diisolir

Saat ini isolir manual. Setiap hari sistem hanya menghitung **Kandidat isolir** (layanan aktif non-FASUM yang lewat jatuh tempo dan tidak ditunda). Admin memilih dan menekan **Isolir terpilih** di menu **Penagihan**. Mode otomatis tersedia tetapi mati sampai owner memutuskan.

### Bagaimana menunda isolir seorang pelanggan

Di **Penagihan > Kandidat isolir**, tekan **Tunda**, isi tanggal (maksimal 60 hari) dan alasan. Admin dan kasir boleh.

### Mengapa pelanggan FASUM tidak muncul di tagihan

FASUM (fasilitas umum) tidak ditagih, tidak punya jatuh tempo, dan tidak masuk kandidat isolir.

### Mengapa angka tunggakan di laporan berbeda dari yang saya hitung

Tunggakan dihitung satu periode harga paket per layanan, bukan akumulasi semua bulan yang terlewat, karena sistem prabayar bergulir.

## Work order dan teknisi

### Work order sudah dikirim teknisi tetapi belum aktif

Hasil kerja harus divalidasi dulu di **Menunggu Validasi** oleh super admin atau owner. Setelah divalidasi, layanan menjadi Aktif dan work order ditutup otomatis.

### Teknisi tidak punya sinyal di lokasi

Aplikasi teknisi tetap bisa dipakai: isi hasil, ambil foto, lalu tekan kirim; semuanya masuk antrean dan terkirim saat sinyal kembali. Lihat [panduan Teknisi](teknisi.md). Di iPhone antrean hanya terkirim saat aplikasi dibuka.

### Kiriman teknisi berstatus Bentrok

Work order berubah di server (dibatalkan, dikembalikan, atau dialihkan). Draf tetap aman. Hubungi admin, lalu **Coba lagi** atau **Buang**.

### Work order PSB dibatalkan, bagaimana nasib lead dan ID pelanggan

Lead kembali berstatus **Dijadwalkan** dan ID pelanggan yang sudah terbit tidak dipakai ulang.

## Jaringan

### Apa arti dry-run, dan kapan perangkat benar-benar diubah

Dry-run berarti perintah hanya dicatat; router atau OLT tidak berubah. Perintah baru benar-benar dikirim bila owner mematikan dry-run global dan menyalakan live untuk router atau OLT yang bersangkutan. Saat ini semuanya dry-run. Lihat [istilah](istilah.md).

### Halaman NOC kosong

Poller NOC mati secara bawaan dan dinyalakan owner di **Pengaturan > Poller NOC** setelah OID SNMP diverifikasi.

### Banyak alarm ONU muncul bersamaan

Biasanya satu penyebab di atasnya (ODP, RK, PON, atau OLT). Sistem menggantikan puluhan alarm ONU dengan satu alarm induk di menu **Alarm**; tangani alarm induknya.

### Redaman berapa yang dianggap bermasalah

Bawaan: peringatan bila RX ONU di bawah -25 dBm, kritis di bawah -27 dBm, terlalu kuat di atas -8 dBm, dan turun lebih dari 2 dB dari baseline instalasi. Ambang dapat diubah owner atau super admin di **Pengaturan > Ambang redaman (NOC)**.

### Mengganti password PPPoE pelanggan

Pada mode password bersama (bawaan) password PPPoE pelanggan tidak diganti per pelanggan: semua memakai password yang sama. Owner/super admin mengisi atau mengubah password bersama di **Pengaturan > Password PPPoE** (hanya berlaku untuk layanan baru). Hanya bila mode **password unik** dipakai, gunakan **Provisioning ONU > Rotasi password PPPoE** agar urutannya aman (ONU dulu, router kemudian); mengganti hanya di router akan membuat pelanggan offline karena ONU masih memakai password lama.

## Halaman pelanggan

### Pelanggan melihat halaman isolir, apa isinya

Pelanggan yang terisolir dialihkan ke halaman yang menampilkan tagihan, cara bayar, dan tombol hubungi admin. Rekening yang tampil diisi di **Pengaturan > Cara pembayaran**; bila kosong, pelanggan diminta menghubungi admin.

### Pelanggan bisa cek tagihan sendiri

Lewat halaman **Cek tagihan** (ID pelanggan dan 4 digit terakhir nomor HP) dengan batas percobaan ketat. Portal pelanggan (login dengan OTP atau tautan dari admin) mati sampai owner menyalakannya.

## Lainnya

### Siapa yang tahu apa yang berubah di sistem

Semua perubahan tercatat di audit log (siapa, kapan, apa). Owner dan super admin dapat menelusurinya.

### Berapa lama pesan WhatsApp masuk disimpan

12 bulan, lalu dihapus otomatis.

### Hal yang belum diputuskan owner

Beberapa perilaku masih memakai pilihan paling aman sementara (misalnya WhatsApp manual, isolir manual, router dan OLT dry-run). Daftarnya ada di `ROADMAP.md` bagian "Butuh keputusan Anda". Panduan ini menyebut "saat ini" untuk hal-hal tersebut; jangan menganggapnya tetap.
