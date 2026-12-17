# Panduan Kasir

Untuk peran **Kasir**. Admin, super admin, dan owner juga bisa memakai menu Kasir. Panduan ini mencakup mencatat pembayaran, kuitansi, setoran harian, dan tugas penagihan yang boleh dilakukan kasir.

## Menu yang tersedia

| Menu | Untuk apa |
|---|---|
| Dashboard | Pendapatan, MRR, dan tunggakan. Kasir tidak melihat laba dan saldo kas. |
| Pelanggan | Mencari dan membaca profil pelanggan (hanya baca). NIK dan foto KTP boleh dilihat kasir. |
| Kasir | Mencatat pembayaran, riwayat pembayaran, setoran kasir |
| Penagihan | Melihat kandidat isolir, mengirim reminder manual, menunda isolir |
| Keuangan | Buku Kas, Transfer, Kategori, Pembayaran Online, Laporan |
| Voucher Hotspot | Menjual voucher WiFi tamu |
| Pesan WhatsApp | Mengirim manual pesan yang sudah disiapkan sistem |
| Inbox WhatsApp | Membaca dan membalas pesan pelanggan |
| Tiket | Mencatat dan memantau keluhan; dari tiket kasir boleh **Buat WO gangguan** dan memilih teknisinya |
| Laporan | Laporan pendapatan dan piutang sesuai hak akses |

Menu **Template Pesan**, **Pegawai & Akses**, dan **Pengaturan** tidak tampil untuk kasir, dan kasir tidak bisa membuka pengaturan lewat alamat langsung (server menolaknya). Kasir tidak melihat menu **Work Order**, tetapi boleh membuat work order **Gangguan** langsung dari halaman tiket (lihat bagian berikut). Kasir tidak bisa mengisolir layanan, membatalkan pembayaran, atau mengisi nominal manual. Tiga hal itu hanya untuk admin.

## Mencatat pembayaran

Langkah ini dipakai setiap kali pelanggan membayar di loket, lewat transfer, atau lewat penagih.

1. Buka menu **Kasir** (tab **Bayar**).
2. Ketik di kolom **Cari ID pelanggan, nama, nomor HP, atau username PPPoE**, lalu pilih pelanggan dari daftar. Bila tidak ketemu, muncul **Pelanggan tidak ditemukan**: periksa ejaan atau cari dengan ID atau nomor HP.
3. Bila pelanggan punya lebih dari satu layanan, pilih di kolom **Layanan** (ditampilkan sebagai username PPPoE dan paket).
4. Periksa kartu layanan di sisi kiri: **Status**, **Paket**, **Jatuh tempo**, **Terlambat**, **Isolir sejak**, dan **Bayar terakhir**.
5. Pilih **Jumlah periode** (1, 2, 3, 6, atau 12; maksimal 12). Satu periode sama dengan satu siklus tagihan (bawaan 30 hari).
6. Lihat kotak hasil hitung: **Total bayar** dan **Jatuh tempo baru** terisi otomatis dari harga paket. Bila jatuh tempo lama sudah lewat atau layanan sedang isolir, masa aktif dihitung ulang dari hari ini.
7. Pilih **Metode bayar**:
   - **Tunai**: pilih akun di **Masuk ke kas**.
   - **Transfer**: pilih akun di **Rekening tujuan**, isi **Tanggal bukti transfer** (tidak boleh setelah hari ini), dan bila ada pilih foto atau PDF di **Bukti transfer (opsional)**.
8. Isi **Catatan (opsional)** bila perlu.
9. Biarkan kotak **Buat pesan konfirmasi WhatsApp ke pelanggan** tercentang agar teks konfirmasi disiapkan.
10. Tekan **Proses Rp ...**. Jendela **Konfirmasi pembayaran** menampilkan ringkasan; periksa sekali lagi lalu tekan **Simpan pembayaran**. Tombol **Kembali** untuk mengoreksi.

Hasilnya muncul di panel **Pembayaran berhasil** dengan nomor kuitansi.

Bila layanan sedang **Isolir**, setelah pembayaran tersimpan status berubah menjadi aktif dan perintah buka isolir ke router diantrekan. Selama mode router masih dry-run, perintah itu hanya dicatat dan router belum berubah; beri tahu admin atau NOC bila pelanggan masih terblokir.

### Kuitansi dan konfirmasi

Di panel hasil:

- **Kuitansi A5** atau **Struk 58 mm**: membuka halaman cetak di tab baru. Kuitansi memuat nama, **alamat**, dan nomor telepon perusahaan; **logo** perusahaan tampil di kuitansi A5 (berwarna) dan di struk 58 mm (kecil, hitam-putih). Alamat dan logo diisi owner atau super admin di **Pengaturan > Perusahaan**; bila belum diisi, bagian itu tidak dicetak.
- **Konfirmasi WhatsApp**: selama kirim otomatis mati (parallel run), statusnya **Menunggu dikirim kasir**. Sejak H0 kirim otomatis menyala dan konfirmasi terkirim sendiri; langkah berikut hanya bila statusnya masih menunggu. Tekan **Buka WhatsApp** (teks sudah terisi), kirim ke pelanggan, lalu tekan **Tandai terkirim**. Alternatif: **Salin teks** lalu tempel sendiri. Bila pesan belum ada, tekan **Buat pesan konfirmasi**.
- **Bukti transfer**: untuk pembayaran transfer, unggah atau lihat bukti di kartu **Bukti transfer**.
- **Pembayaran baru**: kembali ke pencarian pelanggan.

### Hal yang perlu diwaspadai

- **Jangan menekan Simpan dua kali dengan sengaja.** Penekanan ganda tidak membuat pembayaran ganda; sistem menjawab "Pembayaran ... sudah tercatat sebelumnya". Tetapi buka **Riwayat pembayaran** untuk memastikan sebelum mencoba lagi.
- **Pembayaran hanya untuk layanan berstatus Aktif atau Isolir.** Layanan Menunggu pasang, Ditangguhkan, atau Berhenti, serta layanan FASUM (tidak ditagih), tidak bisa dibayar di Kasir; alasannya tampil di kotak abu-abu di sisi kanan. Pembayaran pertama PSB tidak lewat Kasir: teknisi mengisinya di hasil kerja dan tercatat saat work order divalidasi.
- **Pembayaran yang sudah tersimpan tidak bisa diubah atau dihapus.** Bila salah, minta admin membatalkannya (lihat di bawah), lalu catat ulang.
- **Pembayaran online** (QRIS atau virtual account) hanya aktif bila owner sudah menyalakannya. Saat ini penyedia gateway belum dipilih, jadi semua pembayaran dicatat manual di Kasir.

## Riwayat pembayaran

Tab **Riwayat pembayaran** menampilkan semua pembayaran dengan filter **Dari**, **s.d.**, **Metode**, **Kasir**, **Akun kas**, dan status (**Hanya sah**, **Hanya dibatalkan**, **Sah & dibatalkan**). Cari lewat nomor kuitansi, ID, atau nama pelanggan. Kolom **Total sah** menjumlahkan pembayaran yang tidak dibatalkan. Tombol ikon **Kuitansi** membuka ulang kuitansi.

## Membatalkan pembayaran (hanya admin)

Kasir tidak punya tombol **Batalkan**. Alurnya:

1. Kasir memberi tahu admin nomor kuitansi dan alasannya.
2. Admin membuka **Riwayat pembayaran**, menekan **Batalkan**, mengisi **Alasan pembatalan** (wajib, minimal 3 karakter), lalu menyimpan.
3. Pembayaran tidak dihapus: ditandai batal, jatuh tempo dikembalikan, dan uangnya dicatat keluar lagi dari Buku Kas. Pesan konfirmasi yang belum dikirim tidak jadi dikirim.

Pembatalan ditolak dengan penjelasan bila pembayaran itu bukan yang terakhir untuk layanan tersebut, jatuh tempo sudah diubah sejak itu, atau pembayaran berasal dari migrasi spreadsheet (pembayaran migrasi tidak pernah bisa dibatalkan dari ERP). Bila jatuh tempo salah, minta owner atau super admin memakai **Koreksi jatuh tempo** di profil pelanggan (kartu **Layanan**); kasir dan admin tidak punya tombol itu.

## Setoran kasir

Di akhir shift:

1. Buka tab **Setoran kasir**.
2. Pilih **Tanggal rekap** (tombol panah **Hari sebelumnya** dan **Hari berikutnya**).
3. Lihat **Total diterima**, rincian **Per metode & akun kas**, dan **Tunai (harus disetor)**. Pembayaran yang dibatalkan tidak dihitung.
4. Cocokkan dengan uang tunai di laci, lalu tekan **Cetak rekap** bila perlu bukti.

Semua tunai masuk ke satu akun kas tunai bersama; rekap ini memisahkannya per kasir.

## Penagihan untuk kasir

Menu **Penagihan** punya empat tab: **Kandidat isolir**, **Reminder hari ini**, **Kandidat cabut**, **Riwayat job**.

### Reminder hari ini

Setiap hari pukul 09:00 WIB sistem menyiapkan pesan pengingat jatuh tempo (H-2, H-1, dan hari jatuh tempo itu sendiri dengan teks "jatuh tempo hari ini") untuk pelanggan terkait. Selama kirim otomatis mati (parallel run), pesannya menunggu Anda; sejak H0 pesan terkirim sendiri dan tab ini hanya untuk memeriksa statusnya:

1. Buka tab **Reminder hari ini**.
2. Untuk tiap baris, tekan **WhatsApp** (membuka chat dengan teks terisi), atau **Salin**.
3. Setelah terkirim, tekan **Terkirim** agar baris ditandai selesai.
4. Pelanggan yang tidak punya nomor WA diberi lencana **Tanpa nomor WA**; hubungi lewat cara lain.

### Menunda isolir

Pelanggan yang berjanji membayar bisa dikecualikan dari isolir sementara:

1. Tab **Kandidat isolir**, tekan **Tunda** pada barisnya.
2. Isi **Tunda sampai tanggal** (maksimal 60 hari dari hari ini) dan **Alasan (wajib)**.
3. Simpan. Layanan hilang dari kandidat sampai tanggal itu. **Batalkan tunda** (tombol merah di jendela yang sama) membatalkannya.

Penundaan hilang otomatis bila status layanan berubah dari Aktif. Kasir **tidak** menekan **Isolir terpilih**; itu tugas admin.

## Membuat WO gangguan dari tiket

Bila keluhan pelanggan perlu teknisi ke lokasi:

1. Buka tiket di menu **Tiket**. Tiket harus masih berjalan dan sudah terhubung ke layanan pelanggan (bila belum, pilih layanannya dulu).
2. Tekan **Buat WO gangguan**.
3. Centang teknisi yang bertugas (teknisi pertama menjadi ketua). Bila dikosongkan, work order tersimpan sebagai draf dan admin yang menugaskan. Isi **Tanggal jadwal** dan **Catatan untuk teknisi** bila perlu, lalu **Buat WO**.
4. Tiket otomatis berstatus **Diproses** dan tertaut ke work order; tiket selesai otomatis saat work order divalidasi.

Kasir hanya bisa membuat work order Gangguan dari tiket. Menu **Work Order** tetap tidak tersedia, jadi kode work order tampil sebagai teks di tiket dan detailnya dibuka oleh admin, NOC, atau teknisi yang bertugas.

## Keuangan untuk kasir

Menu **Keuangan** untuk kasir berisi **Ringkasan**, **Buku Kas**, **Transfer**, **Kategori**, **Pembayaran Online**, dan **Laporan**. Tab **Fee & Cashback** dan **Kasbon** tidak muncul. Kasir tidak melihat laba rugi dan arus kas per kategori.

## Voucher hotspot

Di menu **Voucher Hotspot**, tab **Penjualan** dipakai untuk menjual voucher: scan atau ketik kode, atau pilih **Rentang nomor**. Voucher yang belum tersinkron ke router tidak boleh dijual. Selama mode router dry-run, voucher belum benar-benar masuk ke router; tanyakan ke NOC sebelum menjual.

## Masalah yang sering muncul

| Gejala | Penyebab dan tindakan |
|---|---|
| Pelanggan tidak ditemukan | Coba ID, nomor HP, atau username PPPoE. Nomor HP ditulis tanpa spasi. |
| Tombol Proses abu-abu | Akun kas belum dipilih, tanggal bukti transfer di masa depan, atau layanan tidak bisa dibayar. |
| "Belum ada akun kas yang cocok" | Belum ada akun kas bertipe tunai (untuk tunai) atau bank (untuk transfer). Minta admin menambahkannya di **Keuangan**. |
| Pelanggan sudah bayar tetapi internet masih mati | Router masih dry-run atau perintah buka isolir gagal. Beri tahu NOC; cek tab **Riwayat** (bagian **Riwayat isolir**) di profil pelanggan. |
| Pesan WhatsApp tidak terkirim sendiri | Selama parallel run kirim otomatis mati: kirim manual lewat **Buka WhatsApp**. Sejak H0 kirim otomatis menyala; bila status **Gagal** atau **Ditahan**, beri tahu admin. Pesan Ditahan lebih dari 24 jam sengaja tidak dikirim otomatis (isinya bisa sudah tidak berlaku). |
| Salah mencatat pembayaran | Minta admin membatalkan, lalu catat ulang. |
