# Pembayaran online (QRIS & virtual account)

Pelanggan membayar tagihan lewat **QRIS** atau **virtual account (VA)** bank. Begitu provider mengirim
notifikasi lunas (webhook), ERP mencatat pembayaran otomatis, menjadwalkan buka isolir (bila perlu) dan
mengirim konfirmasi WhatsApp, persis seperti pembayaran di kasir.

> Semua contoh di dokumen ini memakai nilai fiktif. **Jangan** menempelkan kunci API asli, domain asli,
> atau data pelanggan ke repo ini (repo publik). Kunci disimpan terenkripsi di database lewat menu Pengaturan.

## 1. Gambaran

```
Staf/portal membuat checkout  ->  charge "pending" + QR / nomor VA dari provider
Pelanggan membayar            ->  provider memanggil  POST /api/webhooks/payments/<provider>
ERP memverifikasi tanda tangan -> SATU transaksi: catat pembayaran + tandai charge lunas
Setelah commit                ->  buka isolir (antrean jaringan) + konfirmasi WhatsApp
```

- Provider yang didukung: **Simulator** (uji coba, tanpa jaringan), **Midtrans** (Core API: QRIS dan
  transfer bank VA), **Xendit** (QR Codes dan Virtual Account).
- Bawaan: provider **Tidak dipakai**. Tidak ada yang berubah sebelum owner menyimpan pengaturan dan kunci.
- Nominal checkout = harga paket x jumlah periode + biaya admin (pengaturan, bawaan Rp 0).
- Menu staf: **Keuangan -> Pembayaran Online** (tab Tagihan online, Tinjauan, Rekonsiliasi).
  Pengaturan: **Pengaturan -> Payment gateway** (hanya owner/super admin yang boleh mengubah).
- Halaman **Kasir** menampilkan peringatan bila pelanggan punya tagihan online yang masih menunggu bayar,
  supaya tidak dibayar dua kali.

## 2. Mendapatkan kunci sandbox

Mulailah selalu dari **sandbox** (uang tidak sungguhan).

### Midtrans

1. Daftar di dashboard Midtrans, pilih lingkungan **Sandbox**.
2. Buka *Settings -> Access Keys*. Salin **Server Key** (awalan `SB-Mid-server-`).
3. Aktifkan metode QRIS dan Bank Transfer di *Settings -> Payment* sandbox.
4. Di *Settings -> Configuration*, isi **Payment Notification URL** dengan URL webhook (bagian 3).

Midtrans tidak memakai token terpisah: tanda tangan notifikasi dihitung dari Server Key
(SHA-512 atas `order_id + status_code + gross_amount + server key`).

### Xendit

1. Daftar di dashboard Xendit, pakai mode **Test**.
2. Buka *Settings -> Developers -> API Keys*, buat **Secret Key** dengan izin tulis untuk *QR Codes* dan
   *Virtual Accounts* (awalan `xnd_development_`).
3. Di *Settings -> Webhooks*, salin **Callback Verification Token**. Isi URL webhook untuk event
   *QR Code paid* dan *Fixed Virtual Account paid* dengan URL di bagian 3.

Xendit butuh **dua** nilai: Secret Key dan Callback Verification Token (dikirim sebagai header
`x-callback-token`). Provider baru aktif bila keduanya tersimpan.

### Menyimpan kunci di ERP

1. **Pengaturan -> Payment gateway**: pilih provider, lingkungan **Sandbox**, kanal dan bank, **akun kas
   tujuan**, masa berlaku, biaya admin. Simpan.
2. Di kotak **Kunci API**, tempel kunci lalu simpan. Kunci bersifat **tulis-saja**: setelah tersimpan hanya
   tampil keterangan "tersimpan", tidak pernah ditampilkan lagi dan tidak masuk log. Untuk mengganti,
   simpan kunci baru.
3. ERP menolak kunci produksi di lingkungan sandbox dan sebaliknya.

Kunci dienkripsi dengan `OMVI_ENCRYPTION_KEY` (lihat `docs/deploy.md`); skrip rotasi kunci enkripsi ikut
memutar kolom kunci gateway.

## 3. URL webhook (Cloudflare -> NPM -> ERP)

Provider harus bisa menjangkau ERP dari internet, sedangkan ERP ada di LAN. Pakai jalur yang sama dengan
akses web ERP (`docs/deploy.md` bagian 6): Cloudflare (DNS + proxy) -> Nginx Proxy Manager -> Caddy -> API.

URL yang didaftarkan di dashboard provider (ganti domain dengan milik Anda):

| Provider | URL webhook |
| --- | --- |
| Midtrans | `https://erp.contoh.example/api/webhooks/payments/midtrans` |
| Xendit | `https://erp.contoh.example/api/webhooks/payments/xendit` |
| Simulator | `https://erp.contoh.example/api/webhooks/payments/simulator` (hanya untuk uji) |

Catatan:

- Jalur `/api/webhooks/payments/*` bersifat **publik** (tanpa login) karena dipanggil provider. Keamanannya
  ada pada **verifikasi tanda tangan** (perbandingan waktu-konstan): notifikasi tanpa tanda tangan yang
  benar ditolak (401) dan tidak mengubah apa pun.
- Pastikan Cloudflare tidak memblokir pemanggil provider (Bot Fight Mode, aturan WAF). Bila perlu, buat
  aturan *skip* khusus untuk path `/api/webhooks/payments/`.
- Batas isi 64 KB. Notifikasi yang sama (event id sama) hanya diproses sekali.
- URL persisnya juga ditampilkan di kartu **Payment gateway** (tanpa kunci).

## 4. Menguji dengan Simulator

Simulator tidak memanggil jaringan apa pun dan tidak butuh kunci.

1. **Pengaturan -> Payment gateway**: provider **Simulator**, akun kas tujuan, simpan.
2. Buka **Keuangan -> Pembayaran Online -> Buat QR / VA untuk pelanggan** (tab Tagihan online), pilih pelanggan, periode,
   kanal. QR / nomor VA tampil dan bisa disalin untuk dikirim manual ke pelanggan.
3. Di daftar tagihan, tekan **Simulasikan pembayaran**. ERP menandatangani notifikasi dengan rahasia
   simulator (dibuat otomatis per lingkungan, tersimpan terenkripsi) lalu memprosesnya lewat jalur webhook
   yang sama dengan provider asli.
4. Periksa: pembayaran muncul di Kasir/Keuangan dengan sumber **gateway**, kas bertambah di akun tujuan,
   konfirmasi WhatsApp dan buka isolir mengikuti pengaturan biasa.
5. Ulangi tombol yang sama: hasilnya `duplicate`, tidak ada pembayaran kedua.

Simulator juga dipakai untuk demo ke pengelola tanpa uang sungguhan. Ganti ke provider sungguhan sebelum
dipakai pelanggan. Sistem menegakkannya: Simulator hanya boleh dengan lingkungan **sandbox**; menyimpannya dengan
lingkungan production ditolak, dan bila nilai lama terlanjur tersimpan, portal tidak menawarkan QR/VA, checkout
ditolak, dan tombol simulasi menolak tagihan production.

## 5. Aturan pencatatan

- **Idempoten**: setiap notifikasi punya event id unik per provider. Webhook yang dikirim dua kali (retry
  provider) menghasilkan **satu** pembayaran (kunci idempoten `gateway:<provider>:<id transaksi>`).
- **Satu transaksi**: pembayaran, perubahan status charge, dan catatan event berhasil atau gagal bersama.
  Buka isolir dan WhatsApp dijadwalkan **setelah commit**, tepat sekali.
- **Nominal tidak cocok** dengan charge, **charge tidak dikenal**, atau notifikasi dari lingkungan yang
  berbeda (sandbox vs produksi): status **Perlu ditinjau**, **tidak pernah diposting otomatis**.
- **Dibayar setelah kedaluwarsa**: tetap diposting (uang sudah masuk), **kecuali** periode yang sama sudah
  dibayar di kasir sejak checkout dibuat. Kasus itu masuk **Tinjauan** (alasan "periode sudah dibayar")
  sebagai kandidat **pengembalian dana**.
- **Antrean Tinjauan** (admin): per item bisa **Posting** (setelah dicek) atau **Tutup tagihan tanpa posting**.
  Pengembalian dana ke pelanggan dilakukan **manual** lewat dashboard provider; ERP tidak memicu refund.
- Hasil cek status ke provider yang melaporkan lunas tanpa webhook juga masuk Tinjauan (`poll_paid`);
  saat diposting, ERP memverifikasi ulang ke provider.

### Biaya

- **Biaya admin** (opsional): ditambahkan ke tagihan pelanggan. Dicatat sebagai pemasukan kas kategori
  "Biaya Admin Pembayaran Online".
- **Biaya provider**: bila *Catat biaya provider* aktif, perkiraan biaya (tetap + persen, per kanal) dicatat
  sebagai pengeluaran kas kategori **Biaya Payment Gateway**. Angkanya perkiraan; cocokkan dengan laporan
  settlement provider. Bawaan: tidak dicatat.
- Membatalkan (void) pembayaran asal gateway di Kasir (admin) **membalik** baris biaya admin dan biaya provider
  milik charge-nya dengan baris pembalik (jejak lengkap, tidak ada yang dihapus), lalu memindahkan charge dari
  **Lunas** ke **Perlu ditinjau** dengan alasan "pembayarannya dibatalkan kasir". Charge itu tidak bisa diposting
  ulang. **Pengembalian dana ke pelanggan tetap manual** lewat dashboard provider: ERP tidak pernah memanggil
  refund. Setelah dana dikembalikan, staf menutup tagihan (**Tutup tagihan tanpa posting**) dengan catatan.
  Pembayaran yang dicatat kasir (tunai/transfer) tidak punya charge sehingga tidak terpengaruh.

## 6. Pekerja latar (worker)

Antrean `payment-gateway-jobs` (Redis/BullMQ), dijalankan oleh proses worker:

| Job | Jadwal | Fungsi |
| --- | --- | --- |
| Kedaluwarsa | tiap 1 menit | Charge `pending` yang lewat masa berlaku ditandai kedaluwarsa |
| Polling status | tiap 5 menit | Hanya bila kunci **live** tersimpan: cek charge yang menunggu lebih lama dari batas (bawaan 15 menit) |
| Rekonsiliasi | harian 00:10 WIB | Membandingkan charge hari kemarin dengan pembayaran/kas; ada tugas susulan bila terlewat |

Hasil rekonsiliasi tampil di tab **Rekonsiliasi** (temuan: charge lunas tanpa pembayaran, pembayaran tanpa
charge, selisih nominal, dan seterusnya). Admin dapat menjalankannya manual untuk tanggal tertentu.

## 7. Pindah ke produksi

Lakukan berurutan, jangan melompat:

1. Uji penuh di sandbox (QRIS dan VA, lunas, kedaluwarsa, nominal beda) dan lewat Simulator.
2. Dapatkan akses **produksi** dari provider (verifikasi bisnis, aktifkan QRIS/VA).
3. Buat kunci produksi (`Mid-server-...` atau `xnd_production_...`), dan daftarkan URL webhook di dashboard
   **produksi** (URL sandbox terpisah dari produksi).
4. Di ERP: ubah lingkungan ke **Produksi**, simpan, lalu simpan kunci produksi.
5. Coba satu tagihan nominal kecil dengan pelanggan percobaan, pastikan pembayaran masuk satu kali dan
   dana tercairkan ke rekening yang sama dengan **akun kas tujuan**.
6. Baru buka ke pelanggan. Pantau tab **Tinjauan** dan **Rekonsiliasi** beberapa hari pertama.

Mundur: set provider ke **Tidak dipakai**. Charge yang sudah terbit tetap bisa dibayar pelanggan dan
notifikasinya tetap diproses (kunci dan rahasia tidak dihapus).

## 8. Keamanan & batasan

- Kunci API dan rahasia webhook disimpan terenkripsi (`*_enc`), tidak pernah dikirim ke browser atau
  ditulis ke log/audit; antarmuka hanya melihat `has...` (tersimpan / belum).
- Hanya **owner/super admin** yang boleh menyimpan kunci dan mengubah pengaturan gateway. Admin boleh
  meninjau antrean; kasir boleh melihat dan membuat tagihan.
- Membatalkan charge di ERP **tidak** membatalkan QR/VA di sisi provider; pelanggan yang tetap membayar
  akan masuk lewat webhook dan ditangani aturan di bagian 5.
- Bila proses ERP mati tepat di antara commit dan penjadwalan buka isolir, retry webhook akan dibaca
  `duplicate` dan **tidak** menjadwalkan ulang. Buka isolir manual dari halaman pelanggan.
- Tes otomatis memakai fetch palsu; tidak pernah memanggil provider sungguhan.
