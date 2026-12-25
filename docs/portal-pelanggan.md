# Portal pelanggan (/portal)

Portal swalayan untuk pelanggan: lihat status layanan dan tagihan, riwayat pembayaran + kuitansi, cara bayar
(dan **Bayar online** bila payment gateway aktif), lapor gangguan, serta ganti nama/password WiFi.
Dipisah dari aplikasi staf: bundel kecil sendiri (seperti `/isolir` dan `/cek-tagihan`), API sendiri di
`/api/portal/*`, dan **sesi pelanggan sendiri** (bukan sesi better-auth staf).

> Contoh di dokumen ini fiktif (`erp.example.com`). Jangan menaruh domain, IP, atau nomor asli di repo ini (repo publik).

## 1. Menyalakan portal

Pengaturan › **Portal pelanggan** (owner / super admin):

| Opsi | Bawaan | Arti |
| --- | --- | --- |
| Portal pelanggan aktif | **mati** | Mati = `/api/portal/*` menjawab 404 dan halaman `/portal` (kerangka web statis, selalu 200) langsung menampilkan halaman "404 Halaman tidak ditemukan" |
| Kirim kode login (OTP) lewat WhatsApp | ya | Tetap perlu kirim otomatis WhatsApp (lihat bawah) |
| Pelanggan boleh lapor gangguan | ya | Membuat tiket dengan saluran *Portal pelanggan* |
| Pelanggan boleh ganti nama/password WiFi | ya | Membuat aksi OLT `onu_wifi` (dry-run sampai OLT live) |

Template pesan baru (otomatis di-seed, bisa diedit di *Template Pesan*): `PORTAL_OTP` (hanya otomatis) dan
`PORTAL_LINK` (hanya manual).

## 2. Cara pelanggan masuk

1. **Kode OTP**: pelanggan mengetik ID pelanggan, lalu menerima kode 6 angka di WhatsApp yang terdaftar
   (berlaku 5 menit, maksimal 5 percobaan, kode baru membatalkan kode lama). Kode hanya disimpan sebagai
   HMAC berkunci server. Karena **kirim otomatis WhatsApp masih mati**, halaman masuk otomatis menampilkan
   cara kedua (di bawah) sampai kirim otomatis dinyalakan dan WAHA siap; selama itu tidak ada kode yang dibuat.
2. **Link login dari staf**: di profil pelanggan, tombol **Buat link login portal** (admin / kasir). Tautan
   sekali pakai, berlaku 24 jam, tokennya acak 256 bit (hanya hash yang disimpan) dan ditaruh di fragmen URL
   (`/portal/masuk#t=...`) sehingga tidak ikut tercatat di log proxy. Teksnya dibuat dari template
   `PORTAL_LINK` dan dikirim manual lewat tombol WhatsApp (wa.me). Membuat tautan baru mencabut tautan aktif
   sebelumnya; tautan yang sudah dipakai dihapus dari teks pesan di log.

Semua jawaban kegagalan login seragam (ID tidak ada, nomor kosong, kode salah, kedaluwarsa, terkunci) sehingga
akun tidak bisa dienumerasi. Batas laju: per IP, per ID pelanggan, dan pasangan (ID, IP).
Permintaan kode OTP selalu dijawab paling cepat ~0,6 detik (ditambah jitter) sehingga waktu respons tidak
membedakan ID yang ada dan yang tidak. Bila IP klien tidak terbaca (konfigurasi proxy salah), semua jalur portal
menjawab 503 dan mencatat kesalahan konfigurasi, tidak memakai keranjang batas laju bersama. Catatan: batas
per ID (3 kode / 10 menit) sengaja berlaku untuk ID yang ada maupun tidak (agar tidak bisa dienumerasi), sehingga
pihak ketiga dapat menghabiskan jatah ID tertentu; pelanggan yang terkena tetap bisa masuk lewat tautan login dari staf.

Sesi: token acak 256 bit di cookie `HttpOnly`, `SameSite=Lax`, `Secure` + awalan `__Host-` di produksi
(`__Host-omvi_portal`; `omvi_portal` di dev). Hanya hash-nya di tabel `portal_sessions`. Berlaku 30 hari dan
diperpanjang saat dipakai (paling sering sekali per jam). Maksimal 10 sesi aktif per pelanggan.
Pelanggan memilih **Keluar** atau **Keluar dari semua perangkat**; staf bisa **Cabut semua sesi & tautan** dari
dialog yang sama di profil pelanggan.

## 3. Keamanan

- Semua query portal dibatasi ke `customerId` milik sesi (tidak pernah dari parameter permintaan). ID layanan,
  tiket, dan pembayaran milik orang lain dijawab **404** (sama dengan tidak ada). Ada tes IDOR.
- CSRF: metode yang mengubah data wajib membawa header `Origin` yang termasuk `WEB_ORIGIN` dan isi JSON, plus
  cookie `SameSite=Lax`.
- Tiket: pelanggan hanya melihat status baku dan komentar berlabel *customer*. **Catatan internal tidak pernah
  keluar**, juga nama staf, penugasan, SLA, dan work order. Laporan baru untuk layanan yang masih punya tiket
  berjalan menjadi komentar di tiket itu (tidak ada tiket ganda).
- WiFi: validasi sama dengan driver OLT; aksi lewat antrean OLT yang sama dengan staf (`olt_action_runs` +
  worker), **dry-run sampai pemilik menyalakan OLT live**, SN ONU diverifikasi worker sebelum menulis. Password
  hanya ada di payload terenkripsi; riwayat hanya menampilkan SSID dan penanda "password diganti". Maksimal
  5 permintaan per pelanggan per hari.
- Profil menyamarkan nomor HP; nama, alamat, dan nomor hanya bisa diubah admin. NIK dan foto KTP tidak pernah
  tampil.
- Semua aksi mutasi (login, logout, tiket, WiFi, checkout, pembuatan link) masuk audit log dengan pelaku
  `Pelanggan <ID> (portal)` atau nama staf.
- Respons memakai `Cache-Control: no-store` dan `X-Robots-Tag: noindex`. Di Caddy, path `/portal*` dan
  `/api/portal*` memakai CSP seketat halaman isolir (tanpa peta/tile), `Referrer-Policy: no-referrer`.
- OTP yang menunggu terkirim terlihat di *Pesan WhatsApp* selama 5 menit (kode sudah disamarkan setelah
  dipakai). Akses menu itu hanya untuk staf yang berwenang.

## 4. Payment gateway

Tombol **Bayar online** hanya tampil bila `getGatewaySettingsPublic().enabled` bernilai true. Portal memanggil
**hanya** `createGatewayCheckout({ subscriptionId, periods, channel: "qris" | "va", bankCode?, actor })` dan
`getGatewaySettingsPublic()` dari `apps/api/src/services/payment-gateway.ts`. Berkas itu di cabang ini masih
kerangka (gateway mati, checkout menolak "belum aktif"); integrator menggantinya dengan gateway sebenarnya.

## 5. Routing: Cloudflare → Nginx Proxy Manager → server ERP

Portal ikut domain ERP yang sama; tidak perlu host atau port baru:

```
Pelanggan ─HTTPS─► Cloudflare ─► IP publik ─► NPM ─► server ERP :8081 (Caddy) ─► /api/portal ─► API
```

- Di NPM tidak ada pengaturan khusus: host ERP yang sama meneruskan `/portal` dan `/api/portal` ke Caddy.
- `WEB_ORIGIN` harus memuat origin publik (mis. `https://erp.example.com`), karena pemeriksaan Origin dan CORS
  memakainya. Tautan login dibuat dari origin pertama di `WEB_ORIGIN`.
- IP klien untuk batas laju dan audit dibaca dari header proxy yang tepercaya (lihat `docs/deploy.md`, bagian
  ingress); jangan membaca `X-Forwarded-For` sendiri.
- Bila ingin mengunci halaman staf hanya dari LAN/VPN tetapi portal terbuka, pisahkan di NPM berdasarkan path
  (`/portal`, `/api/portal`, `/assets`, `/favicon.svg`, `/isolir`, `/cek-tagihan`, `/api/public`) atau pakai
  host terpisah yang menuju Caddy yang sama.

### Yang publik tanpa login

| Path | Isi |
| --- | --- |
| `GET /portal*` | Halaman SPA kecil (tanpa data) |
| `GET /api/portal/config` | Nama perusahaan, apakah OTP tersedia, tautan WhatsApp admin |
| `POST /api/portal/otp/request` | Minta OTP (jawaban selalu sama) |
| `POST /api/portal/otp/verify` | Tukar OTP dengan sesi |
| `POST /api/portal/link/consume` | Tukar tautan staf dengan sesi |

Semuanya 404 saat portal dinonaktifkan. Selebihnya (`/api/portal/*`) wajib sesi pelanggan.

## 6. Tampilan portal

- **Menu portal** (Beranda, Bayar, Riwayat, Gangguan, WiFi, Akun) adalah satu menu yang sama di semua ukuran
  layar: di HP menempel di **bawah layar** (ikon dengan label di bawahnya), mulai lebar 640 px menempel di
  **atas halaman** tepat di bawah kepala berlogo. Halaman yang sedang dibuka ditandai huruf tebal, garis tipis,
  dan latar putih (bukan warna saja); pembaca layar mendengar "halaman saat ini".
- Setiap halaman punya judul besar sendiri dan judul tab "<halaman> · <nama perusahaan>": Beranda, Bayar
  tagihan, Riwayat pembayaran, Lapor gangguan, Ganti WiFi, Akun saya. Tombol **Keluar** dan **Keluar dari
  semua perangkat** ada di **Akun**.
- Beranda: angka tagihan besar per layanan dengan status di bawahnya, tombol **Bayar Rp ...** bila ada
  tagihan, dan **Hubungi admin lewat WhatsApp**. ID pelanggan bisa disalin dengan tombol **Salin**.
- Bayar online (QRIS): sesudah **Buat pembayaran**, gambar QR tampil (digambar di browser, tidak ada layanan
  luar) beserta tombol **Salin kode QRIS** untuk aplikasi yang tidak bisa memindai layar sendiri.
- Semua tombol dan isian 48 px dengan teks 16 px (pelanggan membuka di HP, sering di luar ruangan). Saat data
  gagal dimuat, kotak galat selalu punya tombol **Coba lagi**.

### Kuitansi

Kuitansi portal (`/portal/kuitansi/:id`, ukuran A5) memakai dokumen yang sama dengan kuitansi kasir
(`apps/web/src/components/print/receipt-document.tsx`): logo perusahaan dari Pengaturan, atau tanda logo
bawaan bila belum ada logo; label abu tua dan isi hitam; tanpa warna latar (Chrome tidak mencetak latar
kecuali "Grafik latar" dicentang). Seperti kuitansi kasir, jumlah juga ditulis terbilang.

Struk thermal 58 mm (kuitansi kasir, pilihan **Thermal 58 mm**): `@page { size: 58mm auto }` tidak sah
menurut CSS dan Chrome lalu memakai A4/Letter, jadi printer thermal bisa mengeluarkan kertas sepanjang A4.
Tinggi kertas kini dihitung dari tinggi isi struk (ditambah margin 2 mm dan sisa 6 mm), lihat
`apps/web/src/components/print/page-css.ts`.

## 7. Pengujian

`apps/api/test/portal.test.ts` (alur OTP, tautan sekali pakai, sesi + IDOR, tiket, WiFi dry-run, kuitansi,
portal nonaktif) dan `packages/core/test/portal.test.ts` (aturan murni).
