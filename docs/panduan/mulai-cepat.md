# Mulai cepat

Panduan singkat untuk siapa pun yang baru memakai OMVI ERP. Panduan lengkap per peran ada di menu **Bantuan** (paling bawah di menu kiri) dan di folder `docs/panduan/`.

## Masuk ke aplikasi

1. Buka alamat ERP yang diberikan owner di browser (Chrome disarankan).
2. Di halaman **Masuk ke OMVI ERP**, isi **Email** dan **Password**, lalu tekan **Masuk**. Akun dibuat di menu **Pegawai & Akses** oleh Admin, Super Admin, atau Owner; tidak ada pendaftaran sendiri.
3. Setelah masuk, Anda diarahkan ke **Dashboard**. Teknisi yang masuk dari HP otomatis diarahkan ke aplikasi teknisi (`/teknisi`).
4. Untuk keluar, tekan tombol akun di kanan atas (lingkaran berisi inisial nama Anda; di layar lebar namanya ikut tampil), lalu pilih **Keluar**.

Satu orang boleh memegang beberapa peran. Menu utama mengikuti peran Anda: bila sebuah menu tidak ada, berarti peran Anda memang tidak memerlukannya.

## Tata letak layar

- **Menu utama.** Di komputer dan layar lebar, menu utama selalu tampil di sisi kiri. Di HP dan tablet, tekan tombol **Buka menu** (tiga garis) di kiri atas; menu muncul dari kiri dan tertutup sendiri setelah Anda memilih halaman, atau dengan tombol **Tutup menu**, tombol Esc, atau ketukan di luar menu.
- **Halaman yang sedang dibuka** ditandai di menu dengan baris putih dan teks biru. Angka kecil di samping **Menunggu Validasi**, **Tiket**, **Inbox WhatsApp**, dan **Alarm** adalah jumlah yang menunggu; latar merah berarti ada yang terlambat (tiket lewat SLA) atau alarm mayor/kritis.
- **Bagian bawah menu** menampilkan nama perusahaan dan **Versi** aplikasi. Sebutkan versi ini saat melaporkan masalah.
- **Bilah atas** bisa menampilkan dua penanda di kanan:
  - **Server perlu reboot** (kuning, hanya NOC, Owner, dan Super Admin): buka untuk melihat rincian dan menyetujui reboot di halaman **Status Server**.
  - **LIVE** (merah, hanya Owner, Super Admin, Admin, dan NOC): ada OLT atau router yang sedang diubah sungguhan, bukan simulasi. Di HP hanya tulisan **LIVE** yang tampil; nama perangkatnya ada di halaman perangkat masing-masing.
- **Tautan "Lewati ke konten"** muncul saat Anda menekan Tab pertama kali, untuk melompati menu bila memakai papan ketik.

## Efek kaca

Menu, bilah atas, dan jendela dialog memakai efek kaca. Pilihannya ada di tombol akun (kanan atas), bagian **Efek kaca**, dan berlaku untuk perangkat yang sedang dipakai saja:

- **Penuh**: kaca membiaskan isi di belakangnya (Chrome dan Edge); peramban lain memakai blur.
- **Ringan**: hanya blur, lebih hemat baterai. Ini pilihan awal di perangkat dengan memori atau prosesor kecil (termasuk banyak HP) dan di aplikasi teknisi.
- **Mati**: permukaan putih padat, tanpa efek.

Bila HP terasa lambat saat menggulir, pilih **Ringan** atau **Mati**. Isi halaman (tabel, formulir, angka) selalu tampil padat dan tidak terpengaruh pilihan ini.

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
- **Bantuan**: halaman ini.

**Template Pesan**, **Pegawai & Akses**, dan **Pengaturan** hanya tampil untuk Owner, Super Admin, Admin, dan NOC.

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
