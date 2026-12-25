# UAT 02: Super Admin

Penguji: ______________  Tanggal: ____ / ____ / ________  Akun: ______________ (peran Super Admin)

Super admin sama seperti owner untuk semua pemeriksaan hak akses. Daftar ini memfokuskan hal yang dipercayakan kepadanya:
**memvalidasi work order**, mengelola pengaturan dan mode perangkat, dan menjaga keamanan akun. Aturan keselamatan ada di [README.md](README.md).

Tanda: `[ ] Lulus` / `[ ] Gagal`.

## A. Validasi work order

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| A1 | Buka **Menunggu Validasi** (WO PSB uji sudah dikirim teknisi, lihat [05-teknisi.md](05-teknisi.md)) | Daftar menampilkan WO berstatus **Menunggu validasi**; angka penghitung di samping menu sama dengan jumlah baris | [ ] Lulus [ ] Gagal | |
| A2 | Buka detail WO; baca **Kelengkapan hasil** dan **Hasil kerja** | Foto, SN ONT, redaman, dan material tampil; bagian yang kurang ditandai | [ ] Lulus [ ] Gagal | |
| A3 | Pada panel validasi, baca **Yang akan terjadi saat divalidasi** | Pratinjau menyebut: aktivasi layanan, pembayaran pertama, fee yang dicatat, perangkat & topologi, router MikroTik (setelah simpan), pesan aktivasi | [ ] Lulus [ ] Gagal | |
| A4 | Ubah **Paket** atau **Jatuh tempo pertama** di panel lalu cek pratinjau | Pratinjau ikut berubah | [ ] Lulus [ ] Gagal | |
| A5 | Klik validasi lalu **Ya, validasi** | WO menjadi Tervalidasi lalu Selesai otomatis; layanan aktif dengan jatuh tempo benar | [ ] Lulus [ ] Gagal | |
| A6 | Buka profil pelanggan uji hasil validasi | ID pelanggan terbentuk (format sesuai pengaturan), layanan, ONU, dan pembayaran pertama (bila ada) tampil | [ ] Lulus [ ] Gagal | |
| A7 | Cek **Pesan WhatsApp** | Pesan aktivasi berstatus menunggu dikirim manual; **tidak** terkirim otomatis | [ ] Lulus [ ] Gagal | |
| A8 | Validasi WO yang sama sekali lagi (buka detail dari riwayat) | Tidak bisa divalidasi dua kali; tidak ada pembayaran/fee ganda | [ ] Lulus [ ] Gagal | |
| A9 | Pada satu WO uji lain yang menunggu validasi, klik **Kembalikan untuk revisi** dan isi alasan | WO kembali ke status Dikerjakan; teknisi melihat "Perlu revisi" | [ ] Lulus [ ] Gagal | |
| A10 | Masuk sebagai kasir lalu buka **Work Order** | Kasir tidak melihat menu Work Order dan tidak bisa memvalidasi (hanya peran di pengaturan validator + owner) | [ ] Lulus [ ] Gagal | |

## B. Pengaturan dan mode perangkat

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| B1 | Buka **Pengaturan** lalu pilih bagian **Jaringan & pengaman** di daftar bagian (di HP: **Lompat ke bagian**); di blok **Work order** periksa **Role validator** | Halaman melompat ke bagian itu; bawaan super admin dan admin (owner selalu boleh); admin dapat dicabut di sini | [ ] Lulus [ ] Gagal | |
| B2 | Ubah grup teknisi/kirim otomatis dispatch di blok **Work order** | Bilah simpan muncul di bawah blok itu saja ("Perubahan belum disimpan") dan bagian ditandai **Belum disimpan** di daftar bagian; **Simpan** menyimpan dan tercatat di audit log; ulangi lalu **Urungkan** mengembalikan isian | [ ] Lulus [ ] Gagal | |
| B3 | Buka **Router MikroTik** > detail router; coba nyalakan **mode live** pada router uji, lalu matikan lagi | Ditolak bila TLS belum aktif; bila diterima, saklar dry-run global tetap menahan perintah. Kembalikan ke mati | [ ] Lulus [ ] Gagal | |
| B4 | Buka **Provisioning ONU**; lihat tombol **Aktifkan live** / **Matikan live** | Tombol ada untuk super admin; jangan dinyalakan selama UAT | [ ] Lulus [ ] Gagal | |
| B5 | Login sebagai admin lalu coba nyalakan mode live router | Ditolak: hanya owner/super admin | [ ] Lulus [ ] Gagal | |
| B6 | Buka **Pengaturan > Jaringan & pengaman > Saklar perangkat live** | Ketiga saklar (MikroTik, OLT ZTE, GenieACS) menyebut keadaannya dengan kata, misalnya **Router TIDAK diubah**; tombol pembuka saklar (mis. **Izinkan tulis ke router**) meminta konfirmasi bertanda LIVE. Tekan **Batal**, jangan dinyalakan selama UAT | [ ] Lulus [ ] Gagal | |

## C. Akun dan keamanan

| No | Langkah | Hasil yang diharapkan | Hasil | Catatan |
|---|---|---|---|---|
| C1 | **Pegawai & Akses**: buat akun peran Admin; ubah peran; nonaktifkan | Perubahan langsung berlaku; peran lama hilang dari menu pengguna | [ ] Lulus [ ] Gagal | |
| C2 | Layanan pelanggan uji: **Tampilkan password** (mode password bersama: tombol **Buat ulang password** tidak ada) | Password bersama muncul lalu tersembunyi lagi; tindakan tercatat di audit; tidak ada perubahan ke router (dry-run). Bila mode unik dipakai: **Buat ulang password** menghasilkan password baru dan penanda "perlu sinkron" aktif | [ ] Lulus [ ] Gagal | |
| C3 | Pada pelanggan uji, buat **Link login portal** | Tautan sekali pakai tampil dan bisa disalin (hanya bila portal diaktifkan di Pengaturan) | [ ] Lulus [ ] Gagal | |
| C4 | Buka **Status Server** | Status backup/restore/reboot tampil; tombol setujui reboot muncul bila ada permintaan (owner dan super admin selalu boleh, seperti NOC); jangan disetujui selama UAT | [ ] Lulus [ ] Gagal | |

## Hasil

Lulus: ____ / Gagal: ____ / N/A: ____

Daftar yang gagal dan tindak lanjutnya:

1. ____________________________________________
2. ____________________________________________

Tanda tangan penguji: ______________
