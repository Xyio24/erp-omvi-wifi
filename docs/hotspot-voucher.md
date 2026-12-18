# Voucher hotspot

Panduan memakai modul **Voucher Hotspot** (menu "Voucher Hotspot"): membuat voucher WiFi prabayar, mengirimnya
ke router MikroTik, menjual lewat kasir, mencetak kartu, dan memantau pemakaiannya.

> Semua contoh memakai nilai fiktif (`192.0.2.x`, `wifi.contoh.test`, kode `ABCD2345`). **Jangan pernah** menyalin
> password, IP, atau kode voucher asli ke repo ini (repo publik).

## Daftar isi

1. [Cara kerja](#1-cara-kerja)
2. [Prasyarat di router](#2-prasyarat-di-router)
3. [Pengaturan di ERP](#3-pengaturan-di-erp)
4. [Dry-run lalu live](#4-dry-run-lalu-live)
5. [Alur harian](#5-alur-harian)
6. [Cetak kartu dan CSV](#6-cetak-kartu-dan-csv)
7. [Penjualan, kas, dan komisi](#7-penjualan-kas-dan-komisi)
8. [Pemantauan pemakaian](#8-pemantauan-pemakaian)
9. [Hak akses](#9-hak-akses)
10. [Pemecahan masalah](#10-pemecahan-masalah)

---

## 1. Cara kerja

ONU pelanggan memancarkan SSID hotspot di **VLAN 999**. Router MikroTik menjalankan server hotspot di antarmuka
VLAN itu dan menyimpan voucher sebagai **user hotspot** (nama user = kode voucher = password).

```
 Web / API (admin, noc, kasir)
        |  buat batch / tarik voucher         (apps/api; tidak pernah menyentuh router)
        v
 Valkey: antrean BullMQ "hotspot-actions"
        v
 apps/worker  ---- pengaman yang sama dengan aksi jaringan (dry-run global + live per router)
        v
 packages/mikrotik  ---->  router (RouterOS API)
```

Aturan keselamatan, ditegakkan di kode (bukan sekadar kebiasaan):

- **Hanya worker yang menulis ke router.** API hanya membuat baris "run" dan memasukkan job ke antrean.
- **Dry-run bawaan.** Perintah tulis baru benar-benar dikirim bila pengaturan MikroTik `dryRun` dimatikan **dan**
  router itu diaktifkan "mode live". Selain itu perintah hanya dicatat sebagai rencana (nama user disamarkan,
  password ditutup).
- **Hanya user bertanda ERP.** Setiap user hotspot yang dibuat ERP diberi komentar `omvi-v:<kode batch>`
  (mis. `omvi-v:HV-2612-001`). Menambah user tanpa tanda itu ditolak oleh lapisan pengaman. Menonaktifkan atau
  menghapus user hanya dilakukan setelah ERP membaca komentarnya dan memastikan berawalan `omvi-v:`.
- **Tidak pernah menyentuh yang bukan milik ERP.** User hotspot lain, profil user, dan server hotspot tidak
  pernah dibuat, diubah, atau dihapus. Bila nama voucher kebetulan sama dengan user non-ERP, voucher itu dilaporkan
  "bentrok" dan dilewati (user lama tidak ditimpa).
- **Baca ulang.** Setelah menulis (mode live), worker membaca kembali router dan mencocokkan; voucher baru
  ditandai "tersinkron" bila terbukti ada di router.
- **Tidak ada kode di log.** Kode voucher tersimpan terenkripsi (kunci `OMVI_ENCRYPTION_KEY`) dan di daftar
  hanya tampil tersamar. Kode lengkap hanya muncul di halaman cetak dan CSV (keduanya tercatat di audit tanpa kode).

Status voucher: *Dibuat (belum di router)* -> *Siap jual (ada di router)* -> *Terjual* -> *Sedang dipakai* ->
*Habis dipakai* (kuota/durasi terpakai) atau *Kedaluwarsa*; *Dinonaktifkan* bila ditarik.

## 2. Prasyarat di router

ERP **tidak** membuat server hotspot atau profil user. Siapkan dulu di router (lewat Winbox/WebFig/terminal oleh
orang yang bertanggung jawab atas router):

1. **Server hotspot di antarmuka VLAN 999**, dengan alamat/DHCP/NAT sendiri yang terpisah dari jaringan pelanggan
   PPPoE. Catat nama servernya (mis. `hotspot-vlan999`).
2. **Profil user hotspot** (`/ip hotspot user profile`) untuk tiap paket voucher, mis. `voucher-3j`, `voucher-1hari`.
   Batas kecepatan (`rate-limit`) dan `shared-users` diatur di profil ini.
3. **Pastikan nama profil di ERP persis sama** dengan nama profil di router.
4. **Akun API untuk ERP** (yang sama dengan integrasi MikroTik; lihat [mikrotik.md](mikrotik.md)) perlu hak
   baca ke `/ip/hotspot/user` dan hak tulis (`add`, `disable`, `remove`) hanya pada menu itu. Disarankan grup
   khusus dengan izin `api`, `read`, `write`.
5. **Batas waktu per voucher**: ERP mengirim `limit-uptime` (dan `limit-bytes-total` bila profil punya kuota).
   Masa berlaku (hari) dihitung ERP sejak pemakaian pertama, bukan di router.
6. Router yang sama dengan integrasi PPPoE boleh dipakai; atau daftarkan router khusus hotspot di menu Jaringan.

## 3. Pengaturan di ERP

**Pengaturan > Jaringan & pengaman > Voucher hotspot** (hanya owner/super admin yang dapat mengubah). Bilah
"Perubahan belum disimpan" muncul di bawah blok begitu ada isian yang diubah; "Simpan voucher hotspot" nonaktif
selama isian belum valid, dengan alasannya tertulis di bilah (mis. "URL halaman login: URL harus diawali http://
atau https://"). "Urungkan" mengembalikan nilai tersimpan. Di kanan judul blok tertulis apakah voucher boleh dijual
sebelum ada di router.

| Isian | Arti | Bawaan |
|---|---|---|
| Router bawaan | Router untuk profil baru | kosong |
| Nama server hotspot | Server hotspot di router (kosong = semua) | kosong |
| URL halaman login | Dipakai membuat QR di kartu, mis. `http://wifi.contoh.test/login`; harus `http`/`https` | kosong (tanpa QR) |
| Nama DNS hotspot | Dicetak di kartu bila ada | kosong |
| Catatan kartu | Satu baris di bawah kartu | kosong |
| Izinkan jual voucher yang belum tersinkron | Bila mati, kasir hanya bisa menjual voucher yang terbukti ada di router | **mati** |
| Komisi reseller (%) | Persen dari total penjualan bila reseller dipilih (0-50) | **0** |
| Interval baca pemakaian (menit) | 0 = pemantauan mati | **10** |

SSID di kartu mengikuti aturan hotspot ERP: `OMVI-<nomor WhatsApp admin>` (diisi di Pengaturan > Perusahaan,
format `62812...`). Bila nomor kosong, SSID `OMVI` dan halaman cetak menampilkan peringatan.

## 4. Dry-run lalu live

**Cara halaman menyebut mode.** Di bawah judul "Voucher Hotspot" ada strip **Mode perangkat**: satu chip per router
aktif. "Simulasi: Router X" (isian abu bertepi putus-putus) berarti izin live router itu mati, jadi perintah voucher
pasti hanya dicatat. "LIVE: Router X" (chip merah padat) berarti izin live router itu menyala; halaman ini tidak
membaca saklar global MikroTik (kasir juga membuka halaman ini dan tidak boleh memanggil endpoint pengaturan), jadi
anggap voucher ditulis sungguhan kecuali saklar global di Pengaturan masih simulasi. Bila daftar router belum
termuat atau gagal, strip menulis "Mode tidak diketahui" dan worker memeriksa ulang mode saat perintah dikirim.

Tombol yang menulis ke router ikut menyebut mode: "Simulasikan kirim ulang" (biru) saat simulasi, "Kirim ulang yang
belum di router (LIVE)" (merah) saat live, dan "Buat batch (LIVE)" saat profil yang dipilih memakai router live.
Konfirmasi "Tarik dari router" dan "Batalkan batch" menampilkan chip mode di samping tombol setuju. Riwayat aksi
router memakai status yang sama dengan halaman Router: "Diantrekan" (jam netral, belum gagal), "Simulasi",
"Berhasil", "Sebagian", "Gagal", "Dilewati".

1. **Daftarkan router** dan isi kredensial API (Jaringan > Router). Biarkan **mode live per router: mati**.
   Pengaturan MikroTik `dryRun` tetap **aktif** (bawaan).
2. **Buat profil** di tab "Profil & harga": pilih router, isi nama profil MikroTik, batas waktu, kuota
   (opsional), harga, masa berlaku.
3. **Buat batch kecil** (mis. 5 voucher). Worker mencatat run bertipe "kirim" berstatus **dry-run**: lihat tabel
   Riwayat aksi di detail batch. Isinya daftar perintah rencana `/ip/hotspot/user/add ... comment=omvi-v:...`.
   Router tidak berubah dan voucher tetap berstatus "dibuat". Bila router terdaftar & terjangkau, ERP tetap
   *membaca* user yang ada sehingga bentrok nama terlihat sejak dry-run.
4. **Periksa rencana**: nama profil benar, komentar `omvi-v:`, tidak ada user lain yang disebut.
5. **Aktifkan live** (butuh persetujuan pemilik): matikan `dryRun` di Pengaturan > MikroTik **dan** nyalakan
   mode live pada router itu. Dua-duanya harus aktif; salah satu mati = dry-run.
6. **Kirim ulang batch kecil** (detail batch > "Kirim ulang yang belum di router (LIVE)"). Hasil yang diharapkan:
   status run "Berhasil", voucher "Siap jual (ada di router)", dan user `omvi-v:` muncul di `/ip hotspot user print`
   di router.
7. **Uji dari perangkat**: sambungkan ke SSID hotspot, login dengan salah satu kode, pastikan terbatas sesuai
   profil. Setelah itu baru buat batch besar dan mulai berjualan.

Mengembalikan ke dry-run kapan saja: nyalakan lagi `dryRun` atau matikan mode live router. Voucher yang sudah di
router tetap ada; ERP berhenti menulis.

## 5. Alur harian

1. **Buat batch**: tab "Batch" > "Buat batch voucher" (profil, jumlah 1-500, awalan kode opsional, panjang kode 4-12).
   Dialog menampilkan mode router profil itu. Kode diacak kriptografis, tanpa huruf/angka yang mudah tertukar (tanpa
   `0 O 1 I L`) dan tidak ada yang kembar.
2. **Kirim ke router** otomatis lewat antrean. Pantau di "Detail & riwayat" batch; tombol kirim ulang ("Simulasikan
   kirim ulang" atau "Kirim ulang yang belum di router (LIVE)") aman dipakai berkali-kali (voucher yang sudah ada tidak
   dikirim ganda).
3. **Cetak** kartu atau ekspor CSV (bagian 6).
4. **Jual** (bagian 7).
5. **Tarik voucher** yang tidak jadi dipakai: centang voucher di tab "Voucher" (bilah "n voucher dipilih" muncul di
   bawah layar) > "Tarik dari router", atau "Batalkan batch" di detail batch untuk semua yang belum
   terjual. Voucher langsung tidak bisa dijual; worker lalu **menghapus** voucher yang belum terjual/dipakai dari
   router, atau **menonaktifkannya** bila sudah terjual/dipakai. Voucher yang sudah terjual tidak ikut dibatalkan
   saat batch dibatalkan.

## 6. Cetak kartu dan CSV

- **Cetak**: kartu batch di tab "Batch" > "Cetak", atau voucher yang dicentang > "Cetak kartu" di bilah pilihan.
  Halaman cetak terbuka di tab baru dan berisi kartu di kertas
  **A4, 3 kolom x 8 baris (24 kartu per halaman)**: nama perusahaan, SSID, harga, durasi/kuota, kode (dikelompokkan
  `ABCD-2345`), nomor urut, kode batch, dan QR tautan login bila URL login diisi. Tombol "Cetak" memakai dialog cetak
  browser (atur margin ke "Bawaan", skala 100%, matikan header/footer).
- **QR** berisi `URL-login?username=<kode>&password=<kode>` sehingga pelanggan cukup memindai. QR dibuat di
  browser (tanpa layanan luar).
- **CSV**: tautan "CSV" di kartu batch (kolom No, Kode, Batch, Profil, Harga, Status). File berisi kode asli, jadi
  perlakukan seperti uang tunai; tidak di-cache dan tercatat di audit. Sel yang berawalan `=`, `+`, `-`, `@`
  dinetralkan agar aman dibuka di spreadsheet.
- Voucher yang sudah dinonaktifkan tidak ikut dicetak.

## 7. Penjualan, kas, dan komisi

- **Jual** (kasir/admin): tab "Voucher" > "Jual voucher", atau centang voucher > "Jual" di bilah pilihan. Di dialog
  pilih cara: **Terpilih**, **Scan / ketik kode** (huruf besar-kecil dan tanda strip diabaikan), atau **Rentang
  nomor** dalam satu batch ("nomor 1 sampai 20"). Pilih **akun kas** yang menerima uang, lalu "Catat penjualan".
  Menjual tidak mengubah router. Maksimum 200 voucher per transaksi. Bila daftar akun kas atau batch gagal dimuat,
  pilihan menulis "Pilihan gagal dimuat" dengan tombol "Coba lagi".
- **Posting kas**: sistem membuat satu baris **Kas masuk** kategori **"Voucher hotspot"** (total = jumlah harga
  voucher) di akun kas terpilih. Penjualan senilai 0 tidak membuat baris kas.
- **Idempoten**: setiap penjualan membawa `Idempotency-Key`. Klik ganda atau kirim ulang karena jaringan putus
  tidak menggandakan penjualan maupun baris kas; kunci yang sama dengan isi berbeda ditolak.
- **Voucher belum tersinkron** tidak bisa dijual (kecuali opsi di Pengaturan dinyalakan), dan voucher yang sedang
  ditarik atau milik batch yang dibatalkan juga tidak bisa dijual.
- **Komisi reseller**: bila "Komisi reseller (%)" > 0 dan reseller (staf) dipilih saat menjual, sistem membuat
  komisi bertipe lain dengan nilai persen x total. Bawaan 0 = tidak ada komisi.
- **Batalkan penjualan** (admin/noc/owner): membuat baris kas koreksi (keluar) dan membatalkan komisi; voucher
  kembali "tersinkron" dan bisa dijual lagi. Tidak bisa dibatalkan bila ada voucher yang sudah dipakai.
- **Laporan penjualan**: tab "Penjualan" menampilkan **Pendapatan** sebagai angka utama, lalu voucher terjual,
  transaksi, komisi reseller, total per hari, per penjual, dan per profil, dengan isian tanggal "Dari" dan "Sampai".
  Tabel "Transaksi" menandai penjualan yang dibatalkan dengan status "Dibatalkan" dan nominal dicoret.
- Baris kas bertipe `hotspot_sale` dikelola modul ini: koreksi dilakukan lewat pembatalan penjualan, bukan
  mengedit di menu Keuangan.

## 8. Pemantauan pemakaian

Worker membaca uptime dan byte semua user `omvi-v:` di router tiap **interval** (bawaan 10 menit; 0 = mati) dan
memperbarui status:

- **aktif**: sudah ada pemakaian; masa berlaku mulai dihitung sejak saat itu;
- **habis**: batas durasi atau kuota tercapai;
- **kedaluwarsa**: melewati masa berlaku; pada mode live user dinonaktifkan di router.

Pembacaan pemakaian murni baca, sehingga status tetap diperbarui walau dry-run. Tombol "Baca pemakaian <nama router>"
memicu pembacaan sewaktu-waktu. Bila router tidak bisa dibaca (kredensial belum diisi, mati), run dilewati/dicatat
gagal tanpa mengubah apa pun.

## 9. Hak akses

| Peran | Lihat | Buat profil/batch, tarik, batalkan penjualan, baca pemakaian | Jual | Cetak/CSV | Pengaturan hotspot |
|---|---|---|---|---|---|
| owner, super admin | ya | ya | ya | ya | ya |
| admin, noc | ya | ya | ya | ya | tidak |
| kasir | ya | tidak | ya | ya | tidak |
| teknisi, sales, lainnya | tidak | tidak | tidak | tidak | tidak |

Teknisi dan sales yang membuka `/voucher-hotspot` langsung melihat "Anda tidak punya akses ke halaman ini" tanpa
permintaan ke API. Kasir melihat strip mode dari daftar router voucher saja, tanpa membaca pengaturan.

## 10. Pemecahan masalah

| Gejala | Penyebab / tindakan |
|---|---|
| Run "dry-run" padahal sudah live | Salah satu belum aktif: `dryRun` global atau mode live router. Dry-run selalu menang. |
| Voucher tidak bisa dijual: "belum ada di router" | Belum tersinkron. Periksa run kirim di detail batch; jalankan "Kirim ulang yang belum di router". |
| Beberapa voucher "bentrok" | Ada user hotspot non-ERP bernama sama. ERP tidak menimpanya; buat batch baru (kode berbeda). |
| Kirim gagal "tidak bisa dihubungi" | Router mati/akun API salah. Worker mencoba ulang otomatis (maks. 3x), lalu mencatat gagal. |
| Voucher ditarik tapi masih "ditarik" | Worker belum memproses (cek antrean `hotspot-actions` dan log worker) atau router tidak terjangkau. |
| QR tidak muncul | "URL halaman login" di Pengaturan > Jaringan & pengaman > Voucher hotspot kosong. |
| Strip menulis "LIVE" tetapi run tercatat "Simulasi" | Izin live router menyala, tetapi saklar global MikroTik masih simulasi. Halaman voucher sengaja tidak membaca saklar global (kasir); run adalah sumber yang pasti. |
| Peringatan SSID di halaman cetak | Nomor WhatsApp admin belum diisi (Pengaturan > Perusahaan). |
| Ganti kunci enkripsi | `rotate-key` otomatis mengenkripsi ulang kode voucher dan menghitung ulang hash pencarian. |
