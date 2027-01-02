# Staging QA

Lingkungan uji untuk QA: ERP lengkap (web, API, worker, poller NOC) dengan **database dummy**, **router MikroTik
simulator**, dan **OLT ZTE simulator** (telnet + SNMP). Berjalan di server yang sama dengan produksi sebagai stack
terpisah (`omvi-staging`), tanpa pernah menyentuh data produksi maupun perangkat asli. Tidak ada WhatsApp: pesan hanya
tercatat di menu Pesan WhatsApp (ditahan atau manual), tidak pernah terkirim.

> Repo ini publik: domain, IP server, dan isi `.env.staging` hanya ada di server, tidak di repo.

## 1. Apa yang berbeda dari produksi

| Hal | Produksi | Staging QA |
|---|---|---|
| Project compose | `omvi-prod` | `omvi-staging` (kontainer, volume, jaringan sendiri) |
| Image | `omvi/api:local`, `omvi/web:local` | `omvi/api:staging`, `omvi/web:staging` |
| Env file | `.env.production` | `.env.staging` (rahasia acak sendiri, dibuat `init`) |
| Folder host | `/srv/omvi/...` | `/srv/omvi-staging/...` |
| Akses keluar | api/worker/poller ke LAN (router, OLT, WAHA) | **tidak ada**: jaringan `edge` internal |
| Port | listener NPM `:8081`, isolir `:8082` | hanya listener NPM `:8091` |
| Router & OLT | perangkat asli | service `sim` (apps/staging/src/sim.ts) |
| WhatsApp | WAHA (profile `wa`) | tidak ada |
| Mesin pencari | biasa | `X-Robots-Tag: noindex` di semua halaman |

Di pojok kiri bawah setiap halaman ada label **Staging QA: data fiktif, router dan OLT simulator**, dan judul tab
diawali `[Staging QA]`, supaya tidak tertukar dengan produksi.

Karena perangkatnya simulator dan tidak ada jalan keluar, staging sengaja berjalan dalam **mode live**: dry-run
MikroTik dan OLT dimatikan, mode live router dan OLT menyala. Semua aksi (buat secret, isolir, daftar ONU, reboot ONU)
benar-benar dikirim, tetapi hanya ke simulator.

## 2. Data dummy

Dibuat `apps/staging/src/seed.ts` lewat API sungguhan setiap reset:

- Akun per peran: owner, super admin, admin, kasir, NOC, dua teknisi, sales (email `@staging.test`, password acak).
- 1 OLT simulator, 4 PON = 4 area (`STGA` sampai `STGD`), 2 RK per area, 8 ODP per RK.
- 200 pelanggan "Pelanggan Staging NNN" (nomor `0812-0000-xxxx`, alamat dan koordinat fiktif): sekitar 70% lancar,
  20% lewat jatuh tempo, 10% diisolir lewat aksi jaringan. Semua punya ONU terpasang (SN `ZTEG5Bxxxxxx`).
- Perusahaan "OMVI NET Staging", rekening contoh, password PPPoE bersama acak, poller NOC menyala.

## 3. Perilaku perangkat simulator

Simulator (`sim`) membaca database staging saat mulai dan setiap 20 detik. Perilaku tiap pelanggan ditentukan dari
username PPPoE-nya (`apps/staging/src/behavior.ts`), jadi router, OLT, dan SNMP selalu sepakat:

| Porsi | Perilaku | Untuk menguji |
|---|---|---|
| sekitar 80% | stabil, redaman -19 s.d. -23 dBm | tampilan normal |
| sekitar 7% | redaman lemah (-25,5 s.d. -27,5 dBm) | ONU bermasalah, alarm low_rx |
| sekitar 3% | redaman kritis (di bawah -28 dBm) | alarm kritis |
| sekitar 5% | putus-sambung tiap 12 menit | pelanggan tidak stabil, laporan harian |
| sekitar 3% | modem mati 6 jam sehari (dying gasp) | offline lama |
| sekitar 2% | LOS terus-menerus | tiket otomatis |

Selain itu semua ONU di **ODP nomor 8** setiap RK padam (LOS) pada **15 menit pertama setiap 3 jam** (00.00,
03.00, ... WIB), untuk menguji korelasi alarm per ODP dan notifikasi grup NOC (yang tetap tertahan).

Di OLT selalu tersedia 3 ONU belum terdaftar (`ZTEGA...`) di PON 1/1/1 untuk menguji aktivasi ONU. Keadaan router
dan OLT di memori simulator dibangun ulang dari database setiap kali `sim` restart.

## 4. Menyiapkan (sekali, di server)

Sebagai `omvi`, di checkout terpisah dari produksi (mis. `/var/www/html/omvi-staging`, cabang yang sedang diuji):

```bash
git clone https://github.com/Xyio24/erp-omvi-wifi.git /var/www/html/omvi-staging
cd /var/www/html/omvi-staging
sudo ./infra/staging.sh init --domain <domain staging>   # folder /srv/omvi-staging/* dan .env.staging
```

Lalu di `.env.staging` isi `NPM_BIND` (IP LAN server) dan `TRUSTED_PROXY` (IP NPM), sama seperti produksi, dan buka
port `8091` dari IP NPM saja di ufw. Di NPM buat Proxy Host `<domain staging>` ke `http://<IP server>:8091`
(SSL di NPM), dan di Cloudflare buat DNS untuk domain itu. Setelah itu:

```bash
./infra/staging.sh reset      # build, jalankan, isi data dummy (beberapa menit)
sudo ./infra/staging.sh accounts   # daftar akun uji dan passwordnya
```

Bila `STAGING_ACCOUNT_PASSWORD` di `.env.staging` diisi, semua akun uji `@staging.test` memakai password itu setelah
setiap reset. Nilainya ditulis langsung ke database staging sehingga melewati kebijakan password ERP (password umum
pun diterima). Karena email akun uji mudah ditebak, siapa pun yang bisa membuka domain staging dapat login; datanya
tetap fiktif dan staging tidak punya akses keluar.

## 5. Sehari-hari

```bash
./infra/staging.sh reset            # kembalikan data ke kondisi awal (HAPUS semua data staging)
./infra/staging.sh ps               # status
./infra/staging.sh logs -f sim      # sinkron simulator: jumlah ONU dan sesi PPPoE tersambung
git pull && ./infra/staging.sh build api caddy && ./infra/staging.sh up -d --wait   # perbarui kode tanpa reset
```

Reset hanya manual (tidak ada timer). `reset` menghapus volume project `omvi-staging` saja; produksi tidak ikut.
