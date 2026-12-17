# Panduan Teknisi

Untuk peran **Teknisi**. Pekerjaan lapangan dilakukan dari HP lewat **Aplikasi Teknisi** (`/teknisi`), yang bisa dipasang ke layar utama dan tetap dipakai tanpa sinyal.

## Menu yang tersedia

Di aplikasi lengkap (komputer), teknisi melihat **Dashboard**, **Pelanggan** (hanya baca, tanpa NIK dan foto KTP), **Work Order** dan **Tugas Saya** (hanya yang ditugaskan kepada Anda), **Aplikasi Teknisi (HP)**, **Tiket** (hanya baca, hanya tiket yang tertaut ke work order Anda), **Inventaris** (tab **Barang saya**), **Topologi FTTH**, dan **Peta Jaringan**. Di aplikasi teknisi tersedia tiga tab bawah: **Tugas**, **Antrean**, dan **Akun**.

## Memasang aplikasi ke HP

### Android (Chrome)

1. Buka alamat ERP lalu `/teknisi` di **Chrome** dan masuk dengan akun Anda. Teknisi yang masuk dari HP otomatis dibawa ke aplikasi ini.
2. Buka tab **Akun**, tekan **Pasang OMVI Teknisi**, lalu setujui. Bila tombol tidak muncul: menu titik tiga Chrome, pilih **Tambahkan ke layar utama** atau **Instal aplikasi**.
3. Ikon **OMVI Teknisi** muncul di layar utama. Buka dari ikon itu agar tampil seperti aplikasi.
4. **Buka aplikasi sekali saat ada sinyal** setelah dipasang, dan buka daftar tugas hari ini. Data tugas yang pernah dibuka tersimpan di HP sehingga tetap terbaca saat sinyal hilang.

Aplikasi hanya bisa dipasang lewat alamat HTTPS. Bila diminta peringatan keamanan, jangan lanjut dan hubungi admin.

### iPhone (Safari)

iPhone bisa membuka aplikasi, mengisi hasil, dan memindai barcode SN, dengan satu batasan utama:

- Pasang lewat **Safari**: tombol **Bagikan**, lalu **Tambah ke Layar Utama**. Tombol **Pasang OMVI Teknisi** tidak muncul di iPhone.
- **Tidak ada pengiriman latar belakang.** iOS tidak mendukung Background Sync, jadi pekerjaan yang mengantre hanya terkirim saat aplikasi sedang dibuka. Setelah sinyal kembali, buka aplikasi lalu cek tab **Antrean**.
- **Pemindai barcode jalan.** Tekan **Pindai** di isian SN, izinkan akses kamera di Safari, lalu arahkan ke barcode Code 128, QR, atau DataMatrix di label ONT. Bila gagal terbaca, ketik SN manual.
- iOS bisa membersihkan data situs yang lama tidak dibuka. Jangan menyimpan draf atau foto berhari-hari; kirim secepat mungkin.

Pengiriman otomatis di latar belakang hanya tersedia di Android dengan Chrome.

## Alur kerja sehari-hari

1. Admin menugaskan work order kepada Anda. Admin biasanya mengirim pesan ke grup WhatsApp teknisi.
2. Buka tab **Tugas**. Daftar menampilkan work order yang ditugaskan; tekan **Segarkan** untuk memuat ulang. Bila tampil "Menampilkan data terakhir yang tersimpan di HP", Anda sedang offline.
3. Ketuk tugas untuk membuka detail: nama dan alamat pelanggan, jadwal, ringkasan permintaan, ODP dan port, paket.
4. Gunakan tombol **Telepon**, **WhatsApp**, atau **Navigasi ke lokasi** untuk menghubungi dan menuju pelanggan.
5. Sampai di lokasi, tekan **Mulai kerjakan**. Status berubah menjadi **Dikerjakan**. Bila offline, tombol tetap bisa ditekan; perintah masuk antrean.
6. Isi hasil kerja (bagian berikut), lalu **Periksa & kirim**.
7. Setelah terkirim, status menjadi **Menunggu validasi**. Admin atau super admin memeriksa; bila lengkap, work order divalidasi dan ditutup.

### Mengisi hasil kerja

Isian dibagi menjadi langkah-langkah. Setiap langkah menunjukkan kemajuan isian wajib; pilih langkah lewat daftar **Langkah** atau tombol **Sebelumnya** dan lanjut. Isian tersimpan terus-menerus di HP sebagai draf, jadi aman bila aplikasi tertutup.

**Pasang baru (PSB)**, langkahnya:

1. **Registrasi ONT**: kode PON OLT, SN ONT, model ONT, dan nomor ONU. SN diketik (format 4 huruf + 8 karakter, contoh `ZTEG00000001`) atau dipindai dengan tombol **Pindai** lalu arahkan ke barcode. Isian yang sudah diisi otomatis dari provisioning OLT tidak bisa diubah.
2. **Redaman ONU**: redaman TX dan RX ONU (dBm).
3. **Foto & pengukuran**: foto rumah, foto modem atau ONT, foto speedtest, redaman port ODP (dBm), dan panjang kabel drop (m). Tekan **Ambil foto** (kamera) atau **Galeri**. Foto diperkecil otomatis (sisi terpanjang 1600 piksel) dan disimpan di HP sampai terunggah.
4. **Pembayaran pertama**: nominal yang diterima dari pelanggan; bila nominal lebih dari nol, isi juga metode dan akun kas penerima. Pembayaran ini tercatat saat admin memvalidasi, bukan saat Anda mengirim.
5. **Material & catatan**: tekan **Tambah material** untuk barang yang terpakai (dari stok **Barang saya**), dan tulis catatan. Daftar barang butuh sinyal sekali untuk termuat.

**Bangun RK dan Bangun ODP**: lokasi dan kabel (titik lokasi lewat **Ambil lokasi GPS**, tipe dan panjang kabel), redaman input dan output port (output 8 port), foto tampak dalam dan tampak jauh, penanggung jawab, lalu material. Bila muncul "Akurasi rendah", pindah ke tempat terbuka lalu tekan **Ambil ulang**.

**Gangguan**: penyebab gangguan, tindakan perbaikan, foto perbaikan, dan redaman setelah perbaikan.

**Cabut layanan**: apakah ONT dikembalikan (bila ya, SN ONT yang dikembalikan) dan foto pencabutan.

**Ganti perangkat**: SN ONT baru, kondisi perangkat lama, dan redaman RX ONU.

**Buka area**: ringkasan survei. **Pindah alamat** memakai langkah yang sama dengan PSB, tanpa pembayaran pertama.

### Mengirim hasil

1. Di langkah **Periksa & kirim**, baca ringkasan "... dari ... isian wajib terisi". Isian yang belum terisi ditandai dan tombol **Isi** membawa Anda ke isiannya. Isian yang formatnya salah tampil di kotak merah **Isian yang salah**.
2. Tombol **Kirim hasil kerja** baru aktif setelah work order dimulai ("Mulai kerjakan dulu"), semua isian wajib terisi, dan tidak ada isian yang salah.
3. Tekan **Kirim hasil kerja**. Bila ada sinyal, hasil langsung terkirim. Bila offline, muncul pemberitahuan "Offline: hasil masuk antrean dan terkirim otomatis saat ada sinyal".
4. Tombol **Simpan ke server (belum dikirim)** menyimpan isian sementara ke server tanpa mengirim hasil, berguna bila hasil belum lengkap tetapi Anda ingin datanya aman.

Jangan menutup aplikasi sebelum yakin tab **Antrean** kosong. Setelah terkirim pun, admin bisa mengembalikan work order dengan catatan; Anda akan melihat kotak **Perlu revisi** berisi alasannya. Perbaiki isian lalu kirim ulang.

## Bekerja tanpa sinyal

Yang tetap bisa dilakukan offline:

- Membuka daftar tugas dan detail work order yang pernah dibuka.
- Menekan **Mulai kerjakan**, mengisi hasil, mengambil foto, dan menekan **Kirim hasil kerja**.

Yang butuh sinyal:

- Memuat work order baru yang belum pernah dibuka.
- Memuat pilihan (model ONT, daftar barang) untuk pertama kali. Muncul "Pilihan belum termuat (butuh sinyal sekali)".
- Keluar akun.

Banner kuning di bagian atas menunjukkan jumlah kiriman yang menunggu.

## Antrean kiriman

Tab **Antrean** berisi semua yang menunggu terkirim ke server, dalam urutan per work order: **Mulai kerja**, **Unggah foto**, **Simpan hasil sementara**, dan **Kirim hasil kerja**.

- Aplikasi mencoba lagi otomatis dengan jeda bertahap (5 detik, 10 detik, dan seterusnya sampai maksimal 5 menit), serta langsung saat sinyal kembali atau aplikasi dibuka.
- Tekan **Kirim sekarang** untuk memaksa mencoba sekarang.
- Bagian **Draf di HP** menampilkan isian yang belum dikirim. Tekan **Lanjutkan** untuk membukanya, atau ikon tempat sampah untuk menghapus draf dari HP (isian yang belum terkirim hilang; ada konfirmasi).

### Bentrok dan Ditolak

Beberapa kiriman tidak akan berhasil walau dicoba berkali-kali:

- **Bentrok**: work order berubah di server sebelum kiriman masuk, misalnya dibatalkan, dikembalikan, atau dialihkan ke teknisi lain. Draf Anda tetap aman di HP, tetapi tidak bisa dikirim. Baca penjelasan di bawah kiriman, hubungi admin, lalu pilih **Coba lagi** bila admin sudah memulihkan work order, atau **Buang** bila tidak diperlukan lagi.
- **Ditolak**: server menolak isian (misalnya format salah atau foto terlalu besar). Perbaiki isian lalu kirim ulang, atau **Buang**.

Kiriman yang bentrok atau ditolak tidak dicoba otomatis lagi. **Buang** hanya membuang kiriman dari antrean; draf isian tetap tersimpan.

Bila di form muncul **Data work order berubah di server**, ada perubahan di server (misalnya admin mengembalikan work order untuk revisi). Draf di HP tetap dipakai; tekan **Pakai data server** hanya bila Anda memang ingin mengganti isian dengan data dari server (isian di HP akan tertimpa).

## Keluar dari akun

Tab **Akun** berisi tombol **Panduan** (membuka panduan ini di menu Bantuan), **Buka aplikasi lengkap**, dan **Keluar**. Keluar menghapus draf, foto lokal, antrean, dan cache data dari HP. Bila masih ada kiriman yang belum terkirim, muncul peringatan **Keluar dan hapus data di HP?**; tekan **Batal**, kirim dulu lewat **Antrean**, baru keluar. Keluar akun butuh sinyal; bila gagal, data di HP tidak dihapus.

Isi KTP, data login, dan lampiran sensitif tidak disimpan di cache HP.

## Hal yang perlu diingat

- Fee teknisi dan pembayaran pertama dicatat sistem saat validasi. Nominal fee diatur owner dan saat ini 0 sampai diisi.
- Teknisi tidak mengaktifkan atau mengubah router dan OLT. Registrasi ONU dilakukan admin atau NOC dari menu **Provisioning ONU**; perintahnya masih dry-run sampai owner mengaktifkan live.
- Jangan membagikan password PPPoE. Teknisi tidak dapat melihatnya; yang berhak adalah owner, super admin, dan NOC.
- Teknisi hanya membaca topologi dan peta; jalur kabel diubah admin atau NOC.

## Masalah yang sering muncul

| Gejala | Tindakan |
|---|---|
| Tugas tidak muncul | Tekan **Segarkan** saat ada sinyal. Bila tetap kosong, minta admin memastikan work order sudah ditugaskan ke nama Anda. |
| "Work order tidak bisa dibuka" | Work order mungkin dibatalkan atau dialihkan. Hubungi admin. |
| Foto tidak bisa disimpan | Memori HP penuh. Kosongkan ruang lalu ambil ulang. |
| Pemindai barcode tidak jalan | Pastikan akses kamera diizinkan untuk situs ini (Safari/Chrome), cahaya cukup, dan barcode tidak terlalu dekat. Bila tetap gagal, ketik SN manual. |
| Antrean macet di "Menunggu sinyal" | Periksa sinyal, buka aplikasi, tekan **Kirim sekarang**. |
| Tombol **Kirim hasil kerja** abu-abu | Work order belum dimulai, ada isian wajib yang kosong, atau ada **Isian yang salah**. Teks di bawah tombol menjelaskan penyebabnya. |
| Sesi habis | Masuk lagi; draf dan antrean tidak hilang, lalu tekan **Kirim sekarang**. |
