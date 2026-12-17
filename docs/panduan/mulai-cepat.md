# Mulai cepat

Panduan singkat untuk siapa pun yang baru memakai OMVI ERP. Panduan lengkap per peran ada di menu **Bantuan** (paling bawah di menu kiri) dan di folder `docs/panduan/`.

## Masuk ke aplikasi

1. Buka alamat ERP yang diberikan owner di browser (Chrome disarankan).
2. Isi **Email** dan **Password**, lalu tekan **Masuk**. Akun dibuat di menu **Pegawai & Akses** oleh Admin, Super Admin, atau Owner; tidak ada pendaftaran sendiri.
3. Setelah masuk, Anda diarahkan ke **Dashboard**. Teknisi yang masuk dari HP otomatis diarahkan ke aplikasi teknisi (`/teknisi`).
4. Untuk keluar, tekan ikon pintu di pojok kanan atas (tooltip **Keluar**).

Satu orang boleh memegang beberapa peran. Menu yang tampil di sisi kiri mengikuti peran Anda: bila sebuah menu tidak ada, berarti peran Anda memang tidak memerlukannya.

## Peran dan menu utamanya

| Peran | Tugas utama | Menu yang paling sering dipakai |
|---|---|---|
| Owner | Memutuskan, memantau, mengaktifkan mode live | Dashboard, Laporan, Pengaturan, Pegawai & Akses |
| Super Admin | Mengelola sistem dan memvalidasi work order | Menunggu Validasi, Pengaturan, Pegawai & Akses |
| Admin / CS | Pelanggan, work order, tiket, penagihan | Pelanggan, Work Order, Tiket, Penagihan |
| Kasir | Mencatat pembayaran | Kasir, Penagihan, Keuangan |
| Teknisi | Mengerjakan work order di lapangan | Tugas Saya, Aplikasi Teknisi (HP) |
| NOC | Memantau jaringan dan menangani gangguan | NOC, Alarm, Provisioning ONU |
| Sales / AE | Mencatat calon pelanggan | Lead & Sales |

## Menu yang dilihat semua orang

- **Dashboard**: ringkasan sesuai peran. Kasir melihat pendapatan tetapi tidak laba dan saldo kas; NOC melihat hitungan pelanggan dan jaringan tanpa nominal uang.
- **Topologi FTTH** dan **Peta Jaringan**: pohon OLT sampai pelanggan dan peta lokasinya (hanya baca untuk sebagian besar peran).
- **Template Pesan**: teks WhatsApp yang dipakai sistem.
- **Bantuan**: halaman ini.

## Yang perlu Anda tahu sejak awal

- **Pesan WhatsApp masih manual.** Kirim otomatis dimatikan. Sistem tetap membuat teks pesannya (konfirmasi bayar, reminder, aktivasi, tiket), lalu Anda menekan **Buka WhatsApp** atau **Salin**, mengirimnya sendiri, dan menekan **Tandai terkirim**.
- **Perintah ke router MikroTik dan OLT masih dry-run.** Artinya sistem hanya mencatat perintah yang akan dijalankan, perangkat tidak diubah. Mode live dinyalakan owner per router dan per OLT setelah diuji. Lihat [istilah](istilah.md) untuk arti dry-run dan live.
- **Isolir dilakukan manual.** Sistem menghitung daftar kandidat isolir setiap hari, tetapi admin yang memilih dan menekan **Isolir terpilih**.
- **Semua perubahan tercatat** di audit log (siapa, kapan, apa). Pembayaran tidak dihapus, hanya dibatalkan dengan alasan.
- **Data pribadi dibatasi.** NIK dan isi foto KTP hanya terlihat oleh owner, super admin, admin, dan kasir. Password PPPoE hanya dibuka owner, super admin, atau NOC, dan setiap pembukaan tercatat.

## Bila ada kesulitan

1. Cari di **Bantuan** (kolom pencarian di atas daftar panduan).
2. Lihat [FAQ](faq.md) untuk masalah yang sering muncul.
3. Hubungi admin atau owner. Sertakan nomor kuitansi, kode work order, atau ID pelanggan agar mudah dilacak.
