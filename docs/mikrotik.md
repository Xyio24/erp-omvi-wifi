# Integrasi MikroTik

Panduan menyambungkan OMVI ERP ke router MikroTik (RouterOS API): apa yang dilakukan ERP ke router,
lapisan pengamannya, apa yang harus disiapkan di router **sebelum** mode live, dan cara mengujinya
dengan dry-run lebih dulu.

> Semua contoh memakai nilai fiktif: IP `192.0.2.x`, pelanggan `PLG001`. **Jangan pernah** menyalin
> password, sidik jari asli, atau IP asli ke repo ini (repo publik).

## Daftar isi

1. [Gambaran umum](#1-gambaran-umum)
2. [Lapisan pengaman](#2-lapisan-pengaman)
3. [Prasyarat di router sebelum mode live](#3-prasyarat-di-router-sebelum-mode-live)
4. [Mendaftarkan router di ERP](#4-mendaftarkan-router-di-erp)
5. [Uji dengan dry-run dulu](#5-uji-dengan-dry-run-dulu)
6. [Adopsi secret lama](#6-adopsi-secret-lama)
7. [Mengaktifkan mode live](#7-mengaktifkan-mode-live)
8. [Kapan ERP menyinkronkan secret](#8-kapan-erp-menyinkronkan-secret)
9. [Rekonsiliasi](#9-rekonsiliasi)
10. [Pemecahan masalah](#10-pemecahan-masalah)

---

## 1. Gambaran umum

```
Profil pelanggan / kasir / isolir otomatis
        │  enqueueNetworkAction(...)            (apps/api, tidak pernah melempar error)
        ▼
 Valkey: antrean BullMQ "network-actions"        (percobaan ulang + backoff untuk error koneksi)
        ▼
 apps/worker  ── membaca status layanan TERBARU dari database (sumber kebenaran)
        │         ── melewati job basi (mis. isolir yang keduluan pembayaran)
        ▼
 packages/mikrotik (RouterOS API, TLS 8729)  ──►  router
        ▼
 hasil: isolation_events (isolir / buka isolir) atau audit_logs (aksi lain)
```

Aksi yang dikenal:

| Aksi             | Efek di router                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `isolate`        | profil secret menjadi profil isolir (pengaturan *Isolir*, bawaan `ISOLIR`) + putus sesi aktif    |
| `restore`        | profil secret menjadi profil paket (`packages.mikrotik_profile`) + putus sesi aktif              |
| `sync_secret`    | membuat atau memperbarui secret (nama = username PPPoE, profil sesuai status, service `pppoe`)  |
| `disable_secret` | secret dinonaktifkan + sesi diputus (berhenti/ditangguhkan). Secret **tidak pernah dihapus**     |
| `kick_session`   | memutus sesi aktif saja ("Putus sesi" di profil pelanggan)                                      |
| `adopt_secret`   | menambahkan penanda `omvi:<ID pelanggan>` pada secret lama (lihat [bagian 6](#6-adopsi-secret-lama)) |

Semua aksi **idempoten**: menjalankan ulang job yang sama aman.

## 2. Lapisan pengaman

Kode ada di `packages/mikrotik/src/safety.ts` dan `ppp-actions.ts` (diuji terhadap simulator RouterOS).
Aturannya ditegakkan **di kode**, bukan sekadar kebiasaan:

1. **Daftar putih tulis.** Hanya `/ppp/secret` (`add`, `set`, `enable`, `disable`), `/ppp/active`
   (`remove`) dan `/ip/hotspot/user` (`add` hanya dengan komentar `omvi-v:`, serta `disable` dan `remove` berdasarkan id; lihat [hotspot-voucher.md](hotspot-voucher.md)) yang boleh ditulis. Path lain (`/ip/address`, `/ip/route`,
   `/ip/firewall`, `/interface`, `/ip/pool`, `/system`, skrip, scheduler, `/user`, ...) **hanya boleh
   dibaca**; perintah tulisnya ditolak sebelum dikirim. `MikrotikApi` selalu membungkus executor-nya
   dengan pengaman ini, termasuk di dry-run.
2. **Atribut dibatasi.** Secret tidak pernah dihapus atau diganti namanya, dan `local-address`,
   `remote-address`, `caller-id` tidak pernah ditulis. `.id` harus berupa satu id RouterOS (`*1A`),
   bukan nama atau daftar.
3. **Hanya item milik ERP.** ERP hanya mengubah secret yang komentarnya bertanda `omvi:<ID pelanggan>`.
   Secret tanpa penanda tidak disentuh otomatis (harus diadopsi); secret bertanda pelanggan lain
   ditolak.
4. **Pencarian persis nama.** 0 hasil = buat (hanya `sync_secret`); 1 hasil = ubah; **lebih dari 1 =
   berhenti dengan error** (nama ganda di router), tidak ada yang diubah.
5. **Selisih dulu, baca ulang sesudahnya.** ERP menghitung perubahan (sebelum -> sesudah), hanya
   menulis kolom yang berbeda, lalu membaca ulang secret dan mencocokkannya. Ketidakcocokan dicatat
   `gagal` (`verification_failed`). Selisih disimpan di riwayat isolir / audit log. Password tidak
   dibaca balik dari router; di catatan selalu tampil `***`.
6. **Dry-run global = kill switch.** Pengaturan *MikroTik* → `dryRun` (bawaan **aktif**). Perintah tulis
   hanya dikirim bila `dryRun` **mati dan** router itu sendiri diizinkan live (kolom `live_mode`, bawaan
   mati). Dry-run selalu menang. Mematikan dry-run hanya boleh owner/super admin dan diaudit.
7. **Batas laju tulis per router** (bawaan 60 perintah/menit; owner/super admin mengubahnya di Pengaturan > MikroTik,
   `mikrotik.writeRateLimitPerMinute`, 10 sampai 600, berlaku di job berikutnya tanpa restart worker): bila terlampaui,
   job menunggu sebentar atau dicoba ulang nanti, supaya job beruntun tidak membanjiri router. Voucher hotspot punya batas sendiri.
8. **Ganti password hanya bila diminta.** Ganti paket tidak menimpa password secret yang sudah ada
   (modem pelanggan lama masih memakai password lama). Password ERP baru ditulis ke router hanya saat
   password PPPoE diganti lewat ERP (atau centang "tulis juga password" pada aksi *Sinkron secret*).
   Secret baru selalu dibuat dengan password ERP. Pada mode **password bersama** (bawaan, keputusan #40) password
   ERP layanan = password bersama yang diisi di Pengaturan > Password PPPoE, sehingga secret baru memakai password
   yang sama dengan semua pelanggan; layanan baru tanpa password bersama yang terisi gagal disinkronkan dengan pesan
   yang menunjuk ke Pengaturan.

Catatan: RouterOS tidak bisa membatasi user API per path, jadi pembatasan "hanya `/ppp`" ada di kode
ERP (butir 1-3), bukan di user router. Karena itu user API tetap diberi hak sekecil mungkin
([bagian 3](#3-prasyarat-di-router-sebelum-mode-live)).

## 3. Prasyarat di router sebelum mode live

Lakukan di router lewat Winbox/terminal. Perintah di bawah contoh untuk RouterOS 7; sesuaikan dengan
versi Anda.

### 3.1 Sertifikat untuk `api-ssl` + sidik jari SHA-256

Router yang belum punya sertifikat **tidak bisa** dipakai lewat TLS. Buat sertifikat self-signed dan
aktifkan `api-ssl`:

```
/certificate add name=omvi-api common-name=router-contoh days-valid=3650 \
    key-usage=digital-signature,key-encipherment,tls-server
/certificate sign omvi-api
/ip service set api-ssl certificate=omvi-api disabled=no port=8729
/ip service set api disabled=yes        # API polos (8728) dimatikan
```

Baca **sidik jari SHA-256** sertifikat (64 digit heksadesimal, boleh dengan ":"):

```
/certificate print detail where name=omvi-api
```

Salin nilai `fingerprint` ke kolom *Sidik jari sertifikat* di ERP. ERP mengunci koneksi ke sidik jari
itu (pinning): sertifikat lain, termasuk milik penyadap, ditolak (`tls_failed`). Bila sertifikat
diganti/diperbarui, sidik jari ikut berubah dan harus diperbarui di ERP. Mode live **mewajibkan TLS**.
Sidik jari yang sama juga dipakai poller NOC saat membaca router (sesi PPPoE dan traffic), jadi router dengan sertifikat self-signed tetap bisa dipantau
tanpa mematikan verifikasi TLS; tanpa sidik jari poller memakai CA standar dan menolak sertifikat self-signed.

### 3.2 User dan group API khusus dengan hak minimal

Jangan memakai `admin`. Buat group dan user khusus ERP, dibatasi alamat server ERP:

```
/user group add name=omvi-erp policy=api,read,write comment="ERP OMVI (API)"
/user add name=omvi-erp group=omvi-erp address=192.0.2.10/32 password=<password-acak-panjang>
```

- `api`, `read`, `write` cukup untuk membaca `/ppp/secret`, `/ppp/active` dan mengubahnya. **Jangan**
  memberi `policy`, `sensitive`, `reboot`, `ftp`, `ssh`, `telnet`, `winbox`, `web`, `sniff`, `password`.
  ERP tidak perlu membaca password secret, jadi `sensitive` tidak dibutuhkan.
- `address=` membatasi login hanya dari IP server ERP. Batasi juga layanannya:
  `/ip service set api-ssl address=192.0.2.10/32`.
- Password disimpan di ERP terenkripsi (AES-256-GCM, `OMVI_ENCRYPTION_KEY`) dan tidak pernah
  ditampilkan lagi.

### 3.3 Profil `ISOLIR` dan profil paket

- Profil isolir (nama diatur di pengaturan *Isolir*, bawaan `ISOLIR`) **harus sudah ada** di
  `/ppp/profile`, mis. dengan `rate-limit` kecil dan alamat dari pool terpisah. Pengalihan ke halaman
  tagihan (firewall/NAT, address-list) diatur manual di router; ERP **tidak** menyentuh firewall.
- Setiap paket di ERP punya nama profil MikroTik (`packages.mikrotik_profile`, sama dengan nama paket).
  Profilnya harus ada di router; bila tidak, router menolak dan aksi dicatat gagal.
- **`only-one=yes` di SEMUA profil PPP, termasuk `ISOLIR`.** Semua pelanggan memakai satu password PPPoE bersama (keputusan pemilik
  #40; [keamanan.md](keamanan.md) R-09), jadi username (= ID pelanggan) mudah ditebak dan pelanggan yang diisolir bisa mencoba ID
  tetangga. `only-one=yes` membuat satu username tidak bisa login dua kali: sesi tetangga yang sedang aktif tidak bisa dipakai
  ganda. Ini mitigasi, bukan penghapus risikonya:
  ```
  /ppp profile set [find] only-one=yes
  ```
  (atau per profil: `/ppp profile set ISOLIR only-one=yes`). Perintah ini dijalankan manual di router; ERP tidak menulis profil.

### 3.4 Jaringan

Worker ERP menghubungi router di jaringan lokal (port 8729). Pastikan route dan firewall router
mengizinkan server ERP ke `api-ssl`, dan **tidak** membuka port API ke internet.

### 3.5 Konfigurasi ERP

- `OMVI_ENCRYPTION_KEY` harus sama di API dan worker (worker membuka password router & password PPPoE).
- `REDIS_URL` (Valkey) dan `WORKER_QUEUE_PREFIX` sama di API dan worker. Hanya **satu** instance
  worker yang berjalan.

## 4. Mendaftarkan router di ERP

Menu **Router MikroTik** (admin/NOC): nama, host (IP/nama host tanpa `http://`), port API (8729),
TLS, sidik jari sertifikat, username, password, peran (`pppoe_server`), aktif. Lalu klik **Tes
koneksi**: ERP login dan membaca `/system/resource` (versi, uptime, CPU). Tes koneksi hanya membaca.

Bila ada lebih dari satu router PPPoE aktif, pilih **router bawaan** di pengaturan *MikroTik*; bila
hanya satu, itu yang dipakai otomatis.

Di bawah judul halaman ada strip **Mode perangkat**: satu chip per router dengan alasannya, mis.
"Simulasi: Router Utama" + "saklar global MikroTik di Pengaturan masih simulasi", atau "LIVE: Router
Utama" (chip merah padat) bila saklar global mati, router aktif, dan izin live router menyala. Selama
status jaringan belum termuat, strip menulis "Mode tidak diketahui". Kartu aksi jaringan di bawahnya
menulis router bawaan, profil isolir, dan **batas tulis per menit**; kartu ini tetap tampil saat data
memuat atau gagal (dengan tombol "Coba lagi").

## 5. Uji dengan dry-run dulu

Dry-run adalah keadaan bawaan. Di mode ini tidak ada perintah tulis yang dikirim ke router, tetapi ERP
tetap **membaca** router (bila terdaftar & terjangkau) agar pratinjau akurat.

1. Biarkan pengaturan *MikroTik* `dryRun = aktif`, dan `live_mode` router mati.
2. Buka **Rekonsiliasi MikroTik**: lihat selisih secret router vs layanan ERP. Pada awalnya secret
   hasil migrasi tampil sebagai *Secret belum dikelola ERP*.
3. Di profil pelanggan (tab *Layanan*) coba **Isolir sekarang** / **Sinkron secret**: dialog
   menampilkan chip mode router, pratinjau perintah, dan selisihnya. Tombol setuju menyebut modenya:
   "Simulasikan sinkron" (biru) saat simulasi, "Sinkronkan (LIVE)" (merah) saat live. Isolir dan buka
   isolir tetap memakai kata kerjanya karena status layanan di ERP berubah sungguhan walau router
   disimulasikan. Hasilnya tercatat sebagai `dry_run` ("Simulasi") di riwayat isolir/audit dengan daftar
   perintah yang *akan* dikirim.
4. Periksa riwayat: perintah harus hanya berupa `/ppp/secret/set|add|enable|disable` dan
   `/ppp/active/remove`, dan hanya untuk username yang dimaksud.
5. Ulangi sampai tidak ada yang mengejutkan. Jalankan beberapa hari sebelum mode live.

## 6. Adopsi secret lama

Secret yang dibuat sebelum ERP (mis. 24 pelanggan hasil migrasi) belum bertanda `omvi:`. ERP **tidak
mengubahnya otomatis**: isolir/sinkron untuk secret itu gagal dengan pesan *belum dikelola ERP*.

Adopsi (NOC, owner, super admin) hanya menambahkan penanda di awal komentar; komentar lama dipertahankan,
profil/password/kolom lain tidak diubah:

```
komentar sebelum :  Pelanggan Contoh
komentar sesudah :  omvi:PLG001 Pelanggan Contoh
```

Dialog adopsi menampilkan selisih ini (dibaca dari router) sebelum Anda menyetujui. Adopsi per
secret di halaman Rekonsiliasi atau profil pelanggan. Password lama di router/ONT **tidak berubah**
sampai password layanan diubah lewat ERP. Pada mode password bersama (keputusan #40) password lama pelanggan hasil migrasi
**dipakai terus**: owner/super admin mengisi Pengaturan > Password PPPoE dengan nilai yang sama, dan tidak ada rotasi.

## 7. Mengaktifkan mode live

Hanya setelah [bagian 3](#3-prasyarat-di-router-sebelum-mode-live) selesai dan dry-run diuji:

1. Pastikan router terdaftar memakai **TLS + sidik jari**, dan *Tes koneksi* sukses.
2. Owner/super admin mencentang **Izinkan mode live** pada router tersebut (diaudit: `router.live_enabled`).
   Menyimpan dengan izin live meminta konfirmasi "Simpan dengan izin live" yang menyebut apakah router
   langsung diubah sungguhan atau baru setelah saklar global dimatikan.
3. Owner/super admin mematikan **dry-run** di pengaturan *MikroTik* (diaudit: `mikrotik.dry_run_disabled`).
4. Mulai dari satu pelanggan uji: adopsi secretnya, lalu *Isolir sekarang* dan *Buka isolir*; periksa
   di router bahwa profil berganti dan sesi tersambung ulang.

**Mematikan darurat:** nyalakan lagi `dryRun` di pengaturan *MikroTik* (kill switch global); job yang
sedang antre langsung berjalan sebagai dry-run. Mode live per router bisa dimatikan admin/NOC.

Isolir berjalan **manual** untuk sekarang (tombol di profil pelanggan); pengaturan isolir otomatis
dikelola modul penagihan dan tetap lewat `enqueueNetworkAction`.

## 8. Kapan ERP menyinkronkan secret

Modul lain memanggil `enqueueNetworkAction({ action, subscriptionId, reason, actorUserId })`
(`apps/api/src/services/network-actions.ts`, tidak pernah melempar error; panggil **setelah** transaksi
commit). Pemicu `sync_secret`:

| Peristiwa                                    | Status                                            |
| -------------------------------------------- | ------------------------------------------------- |
| Ganti paket                                  | sudah (`PATCH /api/subscriptions/:id`)            |
| Ganti password PPPoE                         | sudah (`PUT /api/subscriptions/:id/pppoe-password`, dengan `syncPassword`) |
| Aktivasi layanan (PSB selesai)               | modul work order wajib memanggil                  |
| Pindah/relokasi ke router atau area lain     | modul work order wajib memanggil                  |
| Layanan ditangguhkan -> aktif kembali        | modul layanan wajib memanggil                     |

`isolate` dipanggil saat status menjadi isolir (telat bayar atau manual), `restore` saat kembali aktif
(pembayaran), `disable_secret` saat berhenti/ditangguhkan.

## 9. Rekonsiliasi

Halaman **Rekonsiliasi MikroTik** membaca `/ppp/secret` dan `/ppp/active` (hanya baca, boleh walau
dry-run, hanya dari router terdaftar) dan membandingkannya dengan layanan ERP:

| Temuan                         | Arti & perbaikan                                                         |
| ------------------------------ | ------------------------------------------------------------------------ |
| Secret tanpa pelanggan         | secret di router tanpa layanan ERP (periksa manual; secret sisa -> nonaktifkan) |
| Pelanggan tanpa secret         | layanan aktif/isolir tanpa secret -> *Sinkron secret* (membuat secret)    |
| Profil tidak sesuai            | isolir di ERP tetapi bukan `ISOLIR` di router (atau sebaliknya) -> isolir/buka isolir/sinkron |
| Status secret tidak sesuai     | nonaktif di router padahal layanan aktif (atau sebaliknya) -> sinkron     |
| Pelanggan berhenti masih online| layanan berhenti, secret aktif/sesi masih ada -> nonaktifkan secret       |
| Secret belum dikelola ERP      | belum bertanda `omvi:` -> **adopsi**                                      |
| Nama secret ganda              | beberapa secret bernama sama; ERP tidak mengubah apa pun -> rapikan manual di router |
| Penanda milik pelanggan lain   | komentar `omvi:` menunjuk pelanggan lain -> periksa manual                |

Tombol perbaikan per baris memakai antrean jaringan yang sama (dry-run dihormati). Halaman ini juga
memuat strip mode per router di bawah judul, dan temuan bisa disaring dengan chip filter.

Setelah aksi dikirim, toast menulis "... diantrekan" (bukan "berhasil"): tulis ke router dibatasi per
menit, jadi perintah bisa menunggu giliran. Di riwayat, perintah yang menunggu tampil sebagai
"Diantrekan" atau "Ditunda" dengan glyph jam netral (bukan gagal).

## 10. Pemecahan masalah

| Gejala (di riwayat isolir / audit)                         | Penyebab & tindakan                                                   |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `belum dikelola ERP (komentar tanpa penanda 'omvi:')`       | adopsi secret dulu ([bagian 6](#6-adopsi-secret-lama))                |
| `Ada 2 secret bernama '...' di router`                     | rapikan duplikat di router lalu coba lagi                             |
| `Verifikasi ... gagal`                                     | router tidak menyimpan perubahan seperti diminta; cek profil ada & hak user API |
| `tls_failed` / sertifikat tidak cocok                      | sidik jari berubah; baca ulang dan perbarui di ERP                    |
| `auth_failed`                                              | username/password API salah atau user dibatasi `address=` lain        |
| `OMVI_ENCRYPTION_KEY belum diisi di worker`                 | isi kunci yang sama dengan API di env worker                          |
| `Batas ... perintah tulis ... tercapai`                    | terlalu banyak job sekaligus; job otomatis dicoba ulang               |
| `dry-run: mode live belum diaktifkan untuk router`         | dry-run global sudah mati tetapi router belum diizinkan live          |
| Antrean tidak jalan                                        | Valkey mati atau worker tidak berjalan; kegagalan masuk antrean tercatat di riwayat |

Job gagal karena koneksi (router mati, timeout, putus) dicoba ulang otomatis dengan jeda bertambah
(30 detik, 1, 2, 4 menit; total 5 percobaan); hasil baru dicatat di percobaan terakhir. Error lain
(login ditolak, sertifikat tidak cocok, bukan milik ERP, duplikat) langsung dicatat gagal.
