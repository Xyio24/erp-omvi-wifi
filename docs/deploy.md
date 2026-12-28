# Deploy produksi OMVI ERP

Panduan memasang OMVI ERP di server sendiri (Ubuntu Server 26.04 LTS di NOC), langkah demi
langkah: menyiapkan server, menjalankan aplikasi, akses lewat Nginx Proxy Manager + Cloudflare,
upgrade, backup ke NAS kantor & restore, reboot setelah update kernel (persetujuan NOC), rotasi
kunci, dan pemecahan masalah.

> Semua contoh memakai nilai fiktif: domain `erp.example.com`, IP `192.0.2.x`. Ganti dengan milik
> Anda. **Jangan pernah** menyalin password, token, atau kunci ke repo ini (repo publik).

## Daftar isi

1. [Gambaran arsitektur](#1-gambaran-arsitektur)
2. [Kebutuhan](#2-kebutuhan)
3. [Menyiapkan server](#3-menyiapkan-server)
4. [Clone repo & mengisi konfigurasi](#4-clone-repo--mengisi-konfigurasi)
5. [Menjalankan pertama kali](#5-menjalankan-pertama-kali)
6. [Akses dari luar: Nginx Proxy Manager (NPM) + Cloudflare](#6-akses-dari-luar-nginx-proxy-manager-npm--cloudflare)
7. [WhatsApp (WAHA) & worker](#7-whatsapp-waha--worker)
8. [Upgrade](#8-upgrade)
9. [Backup ke NAS & restore](#9-backup-ke-nas--restore)
10. [Update kernel & reboot (persetujuan NOC)](#10-update-kernel--reboot-persetujuan-noc)
11. [Rotasi kunci & password](#11-rotasi-kunci--password)
12. [Pemecahan masalah](#12-pemecahan-masalah)
13. [Catatan untuk pengembang](#13-catatan-untuk-pengembang)

Dokumen terkait sebelum dan saat go-live:

- **Preflight produksi**: `./infra/prod.sh preflight` (baca-saja), lihat
  [Preflight produksi (sebelum go-live)](#preflight-produksi-sebelum-go-live).
- **Latihan restore bulanan**: `infra/backup/restore-drill.sh`, langkah dan cara membaca hasil di
  [backup-restore.md](backup-restore.md).
- **Kesiapan & cutover**: halaman **Kesiapan Go-Live** di aplikasi, [runbook cutover](cutover.md),
  [checklist cutover](cutover-checklist.md), [UAT per peran](uat/README.md).
- **Keamanan & performa**: [keamanan.md](keamanan.md), [performa.md](performa.md).

---

## 1. Gambaran arsitektur

```
Pengguna (HP/laptop)
      │ HTTPS
      ▼
Cloudflare (DNS + proxy)
      │ HTTPS ke IP publik kantor (router: 80/443 hanya diteruskan ke NPM)
      ▼
Nginx Proxy Manager (NPM, di LAN) ── TLS berakhir di sini
      │ HTTP di LAN ke <IP server>:8081 (hanya boleh dari IP NPM)
      ▼
┌─ server NOC (Docker Compose, project "omvi-prod") ─────────────────────────────┐
│  caddy :8081 (listener NPM) ── web (file statis SPA)                           │
│                    └── /api/* ──► api :3100 ──► postgres (PostGIS+TimescaleDB)│
│                                     │      └──► valkey (antrean BullMQ)       │
│                                     └──► waha (WhatsApp)  [profile wa]        │
│  migrate (sekali jalan setiap start: migrasi database)                        │
│  worker (antrean WhatsApp & aksi MikroTik, BullMQ) ──► postgres, valkey, waha  │
│  poller (NOC: SNMP OLT & traffic MikroTik, hanya baca) ──► postgres, valkey    │
│  cloudflared  [profile tunnel: alternatif opsional tanpa NPM, bagian 6]       │
└────────────────────────────────────────────────────────────────────────────────┘
   /srv/omvi/storage        file upload (foto) di disk lokal server
   /srv/omvi/host-status    status backup & reboot (ditulis host, dibaca aplikasi)
   /srv/omvi/host-approval  persetujuan reboot dari NOC (ditulis aplikasi)
   /srv/omvi/backups        dump terakhir (staging) sebelum dikirim ke NAS
   /opt/omvi                clone repo + .env.production
   NAS kantor               backup malam 02:00 WIB (restic): dump DB + storage + .env.production
```

| File | Fungsi |
|---|---|
| `infra/docker-compose.prod.yml` | Definisi stack produksi |
| `infra/prod.sh` | Pembungkus `docker compose` (selalu pakai ini) |
| `infra/docker/Dockerfile` | Image `omvi/api` (API, migrasi, worker, poller) & `omvi/web` (Caddy + web) |
| `infra/caddy/Caddyfile` | Web, reverse proxy `/api`, header keamanan, listener NPM, tunnel & halaman isolir (`:8082`) |
| `.env.production.example` | Contoh konfigurasi; salinannya `.env.production` berisi rahasia |
| `infra/cloudflared/config.example.yml` | Contoh aturan Cloudflare Tunnel (alternatif) |
| `infra/server/setup.sh` | Persiapan server (firewall, Docker, folder, dll.) |
| `infra/server/reboot-watch.sh` + `systemd/` | Pemantau reboot setelah update kernel (bagian 10) |
| `infra/backup/` | Backup restic ke NAS, uji restore, unit systemd |

Prinsip keamanan:

- **Tidak ada port database/antrean yang terbuka.** Postgres & Valkey ada di jaringan Docker
  internal tanpa akses internet. Hanya Caddy yang mempublikasikan port, dan default-nya hanya di
  `127.0.0.1`; listener NPM baru terbuka setelah `NPM_BIND` diisi, dan hanya melayani alamat NPM.
- IP pengunjung (audit log, rate limit login) hanya dipercaya dari header yang dikirim NPM
  (`TRUSTED_PROXY`), dan API hanya mempercayai header dari Caddy: klien tidak bisa memalsukannya.
- Container aplikasi berjalan sebagai user non-root, filesystem read-only, tanpa capability Linux.
  **Postgres, Valkey dan WAHA ikut dikeraskan** (keputusan #142, diuji di server lokal): `read_only: true`,
  `cap_drop: [ALL]`, `no-new-privileges`, dan hanya volume datanya + tmpfs kecil (`/tmp`, `/run/postgresql`)
  yang bisa ditulis. Ketiganya berjalan tanpa capability tambahan (`cap_add` kosong): Postgres sebagai user
  `postgres`, Valkey langsung sebagai user `valkey`, WAHA tanpa hak istimewa. Akibatnya, jangan menulis berkas
  besar ke dalam container (mis. dump ke `/tmp` di dalam container): alirkan lewat stdin/stdout (bagian 9).
- **Valkey wajib berpassword** (keputusan #131): `VALKEY_PASSWORD` di `.env.production`; compose memasangnya
  ke Valkey dan ke `REDIS_URL` api/worker/poller. Pengembangan lokal dan CI (job tes) tetap tanpa password.
  Valkey memuat password dari berkas konfigurasi di tmpfs (bukan argumen baris perintah, jadi tidak tampak di
  `ps` host). `./infra/prod.sh preflight` GAGAL bila kosong atau lemah.
- Container **tidak bisa menjalankan perintah di host**: pertukaran dengan host hanya berkas
  status/persetujuan berformat ketat (bagian 10).
- Rahasia hanya ada di `.env.production` (mode 600) dan `/etc/omvi/` di server.

## 2. Kebutuhan

- Server dengan **Ubuntu Server 26.04 LTS** (instalasi minimal + OpenSSH). Saran awal: 4 core,
  8 GB RAM, SSD 100 GB+. Data NOC (time-series) adalah yang paling cepat bertambah.
- Akses SSH dengan **SSH key** (bukan password).
- Domain yang DNS-nya dikelola Cloudflare, akun Cloudflare gratis cukup.
- Nginx Proxy Manager (NPM) yang sudah berjalan di LAN kantor dan IP publik yang meneruskan
  80/443 ke NPM (alternatif tanpa NPM: Cloudflare Tunnel, bagian 6).
- NAS kantor untuk backup malam (NFS, SMB, atau SFTP/SSH). NAS dikelola pemilik dan menyimpan
  salinan seluruh backup.
- Password manager untuk menyimpan kunci-kunci penting (lihat [bagian 4](#4-clone-repo--mengisi-konfigurasi)).

## 3. Menyiapkan server

Login ke server sebagai user admin (yang dibuat saat instalasi Ubuntu), lalu:

```bash
sudo apt update && sudo apt install -y git
git clone https://github.com/Xyio24/erp-omvi-wifi.git ~/omvi-setup

# Ganti dengan public key SSH laptop Anda (isi file ~/.ssh/id_ed25519.pub di laptop)
sudo DEPLOY_SSH_KEY="ssh-ed25519 AAAA...contoh admin@laptop" SWAP_SIZE=2G NPM_IP=192.0.2.5 \
  bash ~/omvi-setup/infra/server/setup.sh
```

`setup.sh` aman dijalankan ulang kapan saja. Yang dikerjakan:

| Langkah | Detail |
|---|---|
| Waktu | Zona waktu `Asia/Jakarta`, sinkron jam dengan chrony |
| Update | `unattended-upgrades` untuk update keamanan Ubuntu. Docker **tidak** ikut diupgrade otomatis. **Tidak pernah reboot otomatis**: reboot menunggu persetujuan NOC (bagian 10) |
| Firewall | ufw: tolak semua koneksi masuk kecuali SSH (dibatasi laju). `NPM_IP=<IP NPM>` mengizinkan **hanya IP itu** ke port NPM (`NPM_PORT`, default 8081). `OPEN_HTTP=1` membuka 80/443 (tidak perlu untuk NPM/tunnel) |
| fail2ban | Blokir IP yang gagal login SSH 5x dalam 10 menit |
| Docker | Docker Engine + compose plugin dari repo resmi Docker; rotasi log & `live-restore` |
| User | User `omvi` (ganti dengan `DEPLOY_USER=`) anggota grup `docker` |
| Folder | `/opt/omvi` (aplikasi), `/srv/omvi/storage` (upload, milik uid 10001 = user di container), `/srv/omvi/backups`, `/srv/omvi/host-status` (status dari host), `/srv/omvi/host-approval` (persetujuan reboot, milik uid 10001), `/etc/omvi` |
| Paket | `restic`, `rclone`, `nfs-common`, `cifs-utils` (backup ke NAS lewat NFS/SMB) |
| Lainnya | Swap opsional (`SWAP_SIZE`), sysctl dasar, batas journal 1 GB |

Opsi tambahan: `SSH_PORT=2222` (bila sshd memakai port lain), `NPM_PORT=8081` (port listener NPM),
`SSH_HARDEN=1` (matikan login SSH dengan password & login root; **pastikan login dengan key sudah
berhasil dulu**).

> Bila muncul "repo Docker belum menyediakan 'resolute'", Docker belum merilis paket untuk Ubuntu
> 26.04. Jalankan ulang dengan `DOCKER_APT_SUITE=noble` (paket Ubuntu 24.04).

> **Penting:** anggota grup `docker` setara root di server. Berikan hanya ke admin tepercaya.

> **Server berupa container LXC (Proxmox):** aktifkan fitur `nesting` dan `keyctl` pada container supaya Docker
> bisa berjalan (sudah diuji dengan mode dikeraskan seperti compose produksi). Kernel milik host, jadi
> `setup.sh` menampilkan peringatan untuk kunci sysctl yang tidak bisa diubah dari dalam. Atur
> `vm.overcommit_memory=1` di host Proxmox, bukan di container: tanpa itu Valkey memberi peringatan dan snapshot
> bisa gagal saat memori ketat. Swap juga diatur dari host, jadi `SWAP_SIZE` tidak perlu diisi.

> **Folder aplikasi bukan `/opt/omvi`:** isi `OMVI_APP_DIR=/var/www/html/omvi` (atau folder pilihan Anda) saat
> menjalankan `setup.sh`, lalu buat tautan `ln -s /var/www/html/omvi /opt/omvi` supaya unit systemd dan contoh
> perintah di dokumen ini tetap berlaku tanpa diubah.

Cek dari laptop bahwa login dengan key berhasil: `ssh omvi@192.0.2.10`.

## 4. Clone repo & mengisi konfigurasi

Sebagai user deploy:

```bash
git clone https://github.com/Xyio24/erp-omvi-wifi.git /opt/omvi
cd /opt/omvi
cp .env.production.example .env.production
chmod 600 .env.production
nano .env.production
```

Isi minimal:

| Variabel | Isi | Cara membuat |
|---|---|---|
| `POSTGRES_PASSWORD` | password database | `openssl rand -hex 32` |
| `VALKEY_PASSWORD` | password Valkey (antrean), **wajib** | `openssl rand -hex 32` (hex supaya aman di URL; beda dari password lain) |
| `BETTER_AUTH_SECRET` | kunci sesi login | `openssl rand -base64 32` |
| `OMVI_ENCRYPTION_KEY` | kunci enkripsi password perangkat/PPPoE | `openssl rand -base64 32` |
| `BETTER_AUTH_URL`, `WEB_ORIGIN` | URL publik ERP, mis. `https://erp.example.com` | |
| `NPM_BIND`, `TRUSTED_PROXY` | IP LAN server ini & IP host NPM (bagian 6) | `ip -4 addr` di server; IP NPM dari router |
| `VITE_MAP_CENTER` | titik tengah peta `lat,lng` area layanan. Dibakukan ke web saat build, dan DIBACA JUGA oleh API saat runtime (lewat `env_file`) untuk menyelesaikan Plus Code pendek di menu Impor Data (lead dan work order); kosong = titik bawaan dan hasil impor memberi peringatan "titik bawaan" | |
| `COMPANY_NAME`, `COMPANY_PHONE`, `COMPANY_BANK_INFO` | data perusahaan untuk seed awal | |

Variabel lain sudah punya default yang aman; penjelasannya ada di komentar file.

**Simpan di password manager** (bukan di server saja):

- `OMVI_ENCRYPTION_KEY`: tanpa kunci ini password perangkat & PPPoE di database (termasuk di
  backup) **tidak bisa dibaca lagi**.
- Seluruh isi `.env.production`, password restic (bagian 9), dan token Cloudflare Tunnel (bila dipakai).
  `.env.production` ikut dibackup ke NAS (bagian 9), tetapi simpan juga salinan terpisah.

### Isian saat deploy (checklist)

Beberapa nilai sengaja **tidak** ada di repo: baru diketahui di hari pemasangan. Isi satu per satu, centang di
sini, lalu jalankan `./infra/prod.sh preflight` (harus tanpa GAGAL, lihat [Preflight produksi](#preflight-produksi-sebelum-go-live)).
Semua IP di bawah adalah contoh (`192.0.2.x`).

| ☐ | Isian | Di mana | Keterangan | Keputusan |
|---|---|---|---|---|
| ☐ | `VALKEY_PASSWORD` | `.env.production` | `openssl rand -hex 32`; kosong = compose menolak mulai dan preflight GAGAL | #131 |
| ☐ | IP LAN server (`NPM_BIND`) dan **IP NPM** (`TRUSTED_PROXY`), plus `NPM_IP` untuk ufw | `.env.production`, `setup.sh` | Bagian 6.1. Selama `TRUSTED_PROXY` masih `127.0.0.1`, listener NPM menolak semua sambungan | #44 |
| ☐ | **Daftar IP Cloudflare + `real_ip_header CF-Connecting-IP`** di NPM | `/data/nginx/custom/http_top.conf` NPM | Bagian 6.3. Tanpa ini audit log & rate limit login melihat IP Cloudflare | #45 |
| ☐ | **80/443 hanya dari rentang Cloudflare** | router / firewall kantor atau Access List NPM | Bagian 6.3. Tanpa ini IP publik yang ditembak langsung bisa memalsukan `CF-Connecting-IP` | #45 |
| ☐ | Jaringan listener halaman isolir: `ISOLIR_BIND`, `ISOLIR_ALLOWED_NETS`, `PUBLIC_ISOLIR_TRUSTED_NETS` | `.env.production` | Bagian 6.6. Rentang PPPoE pelanggan (dua variabel terakhir harus rentang yang sama); `ISOLIR_BIND` = IP LAN server, **bukan** `0.0.0.0` | #86 |
| ☐ | `dst-nat` HTTP pelanggan terisolir ke `ISOLIR_BIND:ISOLIR_PORT` | MikroTik | [halaman-isolir.md](halaman-isolir.md); tanpa masquerade ke server ERP | #86 |
| ☐ | `WAHA_IMAGE` **versi + digest** (bukan `:latest`) | `.env.production` | Bagian 7 (WAHA): `docker pull`, ambil digest, isi `devlikeapro/waha:<versi>@sha256:<digest>` | #35, #129 |
| ☐ | **Chat ID grup NOC** (`noc_group`) dan grup teknisi | ERP, **Pengaturan → WhatsApp** (blok *Grup WhatsApp NOC* dan *Grup WhatsApp teknisi*) atau menu **Pesan WhatsApp → Grup tujuan** (isinya sama) | Dipilih dari **daftar grup WAHA** (tombol *Pilih*) **setelah WAHA terhubung** (QR sudah discan); lalu uji **satu** pesan ke grup itu sebelum alarm NOC otomatis dinyalakan | #47, #116 |
| ☐ | `ACS_CWMP_BIND` = IP server di **VLAN manajemen ONT**, dan firewall port 7547 hanya dari rentang ONT | `.env.production`, MikroTik | Bagian 7 (GenieACS) dan [genieacs.md](genieacs.md) | #119 |
| ☐ | Arsip image GenieACS ke NAS | `./infra/prod.sh acs-image-archive <folder NAS>` | Setelah `./infra/prod.sh build genieacs-cwmp`; bagian 7 (GenieACS) | #121 |

Nilai yang diisi di aplikasi (Pengaturan, bukan `.env.production`) dicatat di [cutover.md](cutover.md) bagian 2.

## 5. Menjalankan pertama kali

```bash
cd /opt/omvi
./infra/prod.sh build          # build image api & web (beberapa menit pertama kali)
./infra/prod.sh up -d --wait   # postgres, valkey -> migrasi -> api -> caddy
./infra/prod.sh ps             # semua harus "healthy"; migrate "Exited (0)"
curl -fsS http://127.0.0.1/api/health      # port 80 hanya di server ini (CADDY_BIND=127.0.0.1)
```

Data awal (sekali saja) & akun owner pertama:

```bash
./infra/prod.sh exec api node dist/seed.mjs
./infra/prod.sh exec api node dist/create-admin.mjs --email pemilik@example.com --name "Nama Pemilik"
```

Password sementara ditampilkan sekali; segera login dan ganti. Seed **jangan** dijalankan di
setiap deploy (paket/template bawaan yang sudah dihapus akan muncul lagi).

**Password PPPoE bersama (keputusan pemilik #40):** semua pelanggan memakai satu password PPPoE yang sama. Setelah login pertama,
owner/super admin membuka **Pengaturan > Password PPPoE** dan mengisinya dengan password yang SAMA dengan password lama pelanggan
hasil migrasi (nilainya tidak disimpan di repo atau di berkas konfigurasi apa pun; hanya di password manager pemilik dan di
database terenkripsi). Selama belum diisi, layanan baru bisa dibuat tetapi tidak bisa diaktifkan atau diprovisioning, dan **Kesiapan
Go-Live** menampilkan item "Password PPPoE bersama" sebagai belum siap. Mengganti password bersama sesudahnya hanya berlaku untuk
layanan baru (perangkat lama tidak berubah). Pasang juga `only-one=yes` di profil PPP ([mikrotik.md](mikrotik.md) bagian 3.3).

Perintah harian:

```bash
./infra/prod.sh ps
./infra/prod.sh logs -f --tail 100 api
./infra/prod.sh restart api
./infra/prod.sh down            # mematikan semua (data tetap aman di volume)
```

Container otomatis menyala lagi setelah server reboot (`restart: unless-stopped`).

### Preflight produksi (sebelum go-live)

`./infra/prod.sh preflight` memeriksa kesiapan server **tanpa mengubah apa pun** (tidak menjalankan
container, hanya membaca env file, `df`, `docker version`, `docker compose config`, status systemd dan
berkas status backup). Jalankan sebelum `up -d` pertama, setelah setiap perubahan `.env.production`,
dan sekali lagi pada hari go-live.

> **Wajib (keputusan #144):** preflight **tanpa satu pun GAGAL** adalah syarat sebelum go-live **dan** sebelum
> setiap update besar (bagian 8: mayor Postgres, perubahan compose/Caddyfile, migrasi besar, perubahan
> `.env.production`). Tiap **PERINGATAN** dibaca dan diputuskan satu per satu (diperbaiki atau dicatat
> sebagai diterima, mis. di catatan rilis). Hasilnya ikut dicatat di [cutover.md](cutover.md) bagian 2.1.

```bash
./infra/prod.sh preflight                    # semua pemeriksaan
./infra/prod.sh preflight --checks env,ports # sebagian saja: env, system, docker, ports, backup
./infra/prod.sh preflight --strict           # PERINGATAN juga dianggap gagal (untuk skrip/CI)
```

| Kelompok | Yang diperiksa |
|---|---|
| `env` | izin file (hanya pemilik), file tidak ikut git, semua variabel wajib terisi, panjang & bentuk rahasia (`BETTER_AUTH_SECRET`, `OMVI_ENCRYPTION_KEY` 32 byte base64, `POSTGRES_PASSWORD`, `VALKEY_PASSWORD` wajib terisi, minimal 16 karakter, aman di URL), rahasia unik dan bukan nilai contoh, `BETTER_AUTH_URL` / `WEB_ORIGIN` https dan bukan alamat contoh, kunci yang tidak dikenal (salah ketik), variabel profil `wa` / `tunnel` / `acs-ui`, konsistensi `NPM_BIND` dengan `TRUSTED_PROXY`, folder storage & status host |
| `system` | ruang disk (GAGAL < 5 GB, PERINGATAN < 20 GB), RAM, jam tersinkron NTP, zona waktu |
| `docker` | versi Docker Engine (>= 24.0) dan Compose (>= 2.24) |
| `ports` | `docker compose config` valid; tidak ada port yang dipublikasikan ke `0.0.0.0` (Docker melewati ufw); layanan internal (postgres, valkey, api) tidak membuka port ke host |
| `backup` | `backup.env` ada, repo & password restic terisi, NAS ter-mount, timer systemd aktif, backup sukses terakhir (batas 36 jam), uji restore terakhir |

Exit code 0 = tidak ada **GAGAL**; 1 = ada GAGAL; 2 = salah pakai. Perbaiki semua GAGAL sebelum go-live;
PERINGATAN dibaca dan diputuskan satu per satu. Batas bisa disesuaikan lewat environment
(`PREFLIGHT_MIN_DISK_FAIL_GB`, `PREFLIGHT_MIN_DISK_WARN_GB`, `PREFLIGHT_MIN_MEM_MB`,
`PREFLIGHT_MAX_BACKUP_AGE_HOURS`, `BACKUP_ENV_FILE`).

### Memantau server

- **Status Server** (menu, admin/NOC): backup, uji restore, reboot, dan **Antrean & job latar**
  (jumlah job menunggu/aktif/tertunda/gagal tiap antrean BullMQ, jadwal berikutnya dan kapan terakhir
  berjalan, plus job harian penagihan). Hanya baca; jika Valkey mati kartu ini menampilkan "Valkey
  tidak terjangkau". Data juga lewat `GET /api/system/queues`.
- **ID permintaan**: Caddy memberi tiap permintaan UUID (header `X-Request-Id`); API mencatatnya di log
  akses (JSON satu baris di produksi: `./infra/prod.sh logs api | jq 'select(.id=="...")'`) dan
  mengembalikannya di header respons serta di galat 500 (`requestId`), sehingga satu laporan "ada error"
  dari pengguna bisa dilacak ke baris log yang tepat. Token & tautan sekali pakai di path disamarkan di log.
- **Rotasi log**: semua container memakai driver `json-file` dengan `max-size: 10m` dan `max-file: 5`
  (maks. 50 MB per container); dijaga oleh tes `deploy-config`.

## 6. Akses dari luar: Nginx Proxy Manager (NPM) + Cloudflare

Alur default: **Cloudflare → IP publik kantor → NPM (di LAN) → server ini**. Port 80/443 hanya
dibuka di NPM; server ERP tidak terbuka ke internet. TLS berakhir di NPM, lalu NPM meneruskan HTTP
biasa lewat LAN ke listener khusus Caddy (`:8081`). Listener itu hanya melayani alamat NPM; sambungan
dari alamat lain dijawab `403` oleh Caddy sendiri (ufw saja tidak cukup: port yang dipublikasikan
Docker melewati ufw).

### 6.1 Di server ERP

1. Di `.env.production` (ganti dengan IP milik Anda):
   ```ini
   NPM_BIND=192.0.2.10          # IP LAN server ini (BUKAN 0.0.0.0)
   NPM_PORT=8081
   TRUSTED_PROXY=192.0.2.5      # IP host NPM (beberapa dipisah spasi; CIDR boleh)
   BETTER_AUTH_URL=https://erp.example.com
   WEB_ORIGIN=https://erp.example.com
   ```
   Biarkan `CADDY_BIND=127.0.0.1` dan `COMPOSE_PROFILES` tanpa `tunnel`. Selama `TRUSTED_PROXY`
   masih `127.0.0.1` (default), listener NPM menolak semua sambungan.
2. Firewall: izinkan hanya NPM ke port itu (aman dijalankan ulang):
   ```bash
   sudo NPM_IP=192.0.2.5 NPM_PORT=8081 bash /opt/omvi/infra/server/setup.sh
   # hasilnya: ufw allow from 192.0.2.5 to any port 8081 proto tcp
   ```
3. `./infra/prod.sh up -d --wait`
4. Uji dari host NPM: `curl -i http://192.0.2.10:8081/api/health` harus `200`. Dari komputer lain
   di LAN, perintah yang sama harus `403 Forbidden`.

### 6.2 Di NPM (Proxy Host)

**Tab Details**

| Isian | Nilai |
|---|---|
| Domain Names | `erp.example.com` |
| Scheme | `http` |
| Forward Hostname / IP | `192.0.2.10` (IP LAN server ERP) |
| Forward Port | `8081` |
| Cache Assets | mati (Caddy sudah mengatur cache aset ber-hash) |
| Block Common Exploits | hidup |
| **Websockets Support** | **hidup** (untuk WebSocket/SSE; dipakai fitur realtime NOC berikutnya) |

**Tab SSL**: pilih/ minta sertifikat (Let's Encrypt dengan DNS challenge Cloudflare, atau Cloudflare
Origin Certificate), lalu aktifkan **Force SSL** dan **HTTP/2 Support**. HSTS boleh diaktifkan
setelah semuanya berjalan baik.

**Tab Advanced** (Custom Nginx Configuration):

```nginx
# Upload foto: minimal sama dengan CADDY_MAX_BODY (default 25MB)
client_max_body_size 25m;
# Request panjang & SSE: jangan putus/ditahan di NPM
proxy_read_timeout 300s;
proxy_send_timeout 300s;
proxy_buffering off;
# Header yang dipakai server ERP (NPM biasanya sudah mengirimnya; ditulis agar eksplisit)
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

**Menu Impor Data (unggah spreadsheet).** Berkas `.xlsx` diunggah lewat `POST /api/sheet-import/files`. Batas aplikasinya 5 MiB per berkas (badan multipart sampai 5 MiB + 64 KiB), jadi
`client_max_body_size 25m` di atas dan `CADDY_MAX_BODY` bawaan 25MB sudah cukup; **jangan** menurunkan salah satunya di bawah 6 MiB. Jawaban `413` berbentuk JSON dengan `code`
`file_too_large` atau `body_too_large` datang dari aplikasi (batas 5 MiB terlewati); `413` tanpa JSON datang dari NPM atau Caddy (batasnya terlalu kecil). Membaca satu berkas butuh sekitar 1 detik,
jauh di bawah `proxy_read_timeout 300s`. Unggahan tidak perlu dikecualikan dari Cloudflare: ukurannya di bawah batas 100 MB paket gratis.

Header penting yang harus sampai ke server: `Host`, `X-Forwarded-For`, dan `X-Forwarded-Proto`
(`https`). Caddy membaca rantai `X-Forwarded-For` dari **kanan** dan melewati alamat `TRUSTED_PROXY`,
jadi entri palsu yang ditulis klien di kiri rantai tidak pernah dipakai.

### 6.3 IP pengunjung yang benar (Cloudflare di depan NPM)

NPM hanya melihat alamat sambungan; bila sambungan datang dari Cloudflare, yang terlihat adalah
alamat server Cloudflare, bukan pengunjung. Supaya audit log & rate limit login memakai IP
pengunjung asli, buat file `/data/nginx/custom/http_top.conf` di volume data NPM (restart NPM
sesudahnya):

```nginx
# Daftar lengkap & terbaru: https://www.cloudflare.com/ips-v4 dan https://www.cloudflare.com/ips-v6
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 103.21.244.0/22;
# ... (semua rentang IPv4 & IPv6 dari daftar Cloudflare)
real_ip_header CF-Connecting-IP;
```

Dengan begitu `$remote_addr` di NPM = IP pengunjung, dan NPM menaruhnya di ujung kanan
`X-Forwarded-For`. **Batasi juga 80/443 di router/firewall kantor hanya dari rentang IP Cloudflare**
(atau Access List NPM): tanpa itu, siapa pun yang menembak IP publik langsung bisa memalsukan
`CF-Connecting-IP`.

Alternatif: bila NPM hanya bisa dijangkau dari Cloudflare, isi `CLIENT_IP_HEADER=Cf-Connecting-Ip`
di `.env.production` dan `./infra/prod.sh up -d caddy`.

Cek hasilnya: login ke ERP, buka **Pengaturan** lalu simpan salah satu nilai, dan lihat IP di audit
log (`select ip from audit_logs order by id desc limit 1` via
`./infra/prod.sh exec postgres psql -U omvi -d omvi`). Harus IP Anda, bukan IP NPM atau Cloudflare.

### 6.4 Cloudflare

- DNS: record `erp` (A) ke IP publik kantor, **Proxied** (awan oranye).
- SSL/TLS: mode **Full (strict)** (sertifikat di NPM valid); aktifkan **Always Use HTTPS**.
- Lapisan login tambahan dengan **Cloudflare Access** (Zero Trust → Access → Applications), mis.
  hanya email karyawan yang boleh membuka halaman login.

### 6.5 Alternatif opsional: Cloudflare Tunnel

Tanpa NPM dan tanpa membuka port di router: cloudflared membuat koneksi **keluar** dari server ke
Cloudflare. Pilih salah satu per hostname (NPM **atau** tunnel), jangan keduanya.

1. Cloudflare dashboard → **Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel** →
   pilih **Cloudflared**, beri nama mis. `omvi-erp`.
2. Pada langkah instalasi, salin **token** (teks panjang setelah `--token`). Abaikan perintah
   instalasinya; cloudflared sudah ada di stack.
3. Tab **Public Hostname** → tambah: subdomain `erp`, domain `example.com`, service **HTTP**,
   URL `caddy:8880`. Port 8880 adalah listener Caddy khusus tunnel (tidak dipublikasikan ke
   host): hanya di sana Caddy memercayai IP pengunjung dari header `Cf-Connecting-Ip`. Jangan
   arahkan ke `caddy:80`: semua pengguna akan tampak dari satu IP (cloudflared) sehingga rate
   limit login berlaku bersama.
4. Di `.env.production`:
   ```ini
   COMPOSE_PROFILES=tunnel
   CLOUDFLARE_TUNNEL_TOKEN=<token dari langkah 2>
   SITE_ADDRESS=:80
   CADDY_BIND=127.0.0.1
   BETTER_AUTH_URL=https://erp.example.com
   WEB_ORIGIN=https://erp.example.com
   ```
5. `./infra/prod.sh up -d --wait` lalu buka `https://erp.example.com`.

Disarankan: Cloudflare SSL/TLS mode **Full**, **Always Use HTTPS**, dan Cloudflare Access.
Alternatif tanpa dashboard (aturan di file, *locally-managed*): lihat
`infra/cloudflared/config.example.yml`. Salinannya `infra/cloudflared/config.yml` di-gitignore.

### 6.6 Halaman isolir & cek tagihan (publik, tanpa Cloudflare)

Dua halaman dapat dibuka **tanpa login** (data minimal, nama disamarkan, dibatasi laju per IP):

| Halaman | Path | Lewat mana |
|---|---|---|
| Cek tagihan (ID pelanggan + 4 digit HP) | `/cek-tagihan`, `POST /api/public/cek-tagihan` | Domain ERP biasa (NPM/Cloudflare) **atau** listener isolir |
| Halaman isolir (pelanggan dikenali dari IP) | `/isolir`, `GET /api/public/isolir` | **Listener isolir Caddy `:8082`**, langsung dari LAN |

Pelanggan yang diisolir tidak bisa memakai Cloudflare/NPM (internetnya dibatasi, DNS-nya bukan domain
ERP), jadi MikroTik mengalihkan HTTP mereka ke listener Caddy **`:8082`** di server ERP. Listener ini:

- dipublikasikan hanya ke IP LAN server (`ISOLIR_BIND`) dan **hanya melayani rentang PPPoE pelanggan**
  (`ISOLIR_ALLOWED_NETS`); sumber lain dijawab `403` oleh Caddy sendiri (port Docker melewati ufw);
- hanya meneruskan `/api/public/*` ke API (API lain tidak terjangkau dari sini), menyajikan halaman
  `/isolir` dan `/cek-tagihan` beserta asetnya, dan mengalihkan path/host lain ke `/isolir`;
- tidak pernah memercayai header IP klien: Caddy menulis **alamat TCP asli** ke header
  `X-Omvi-Isolir-Peer` (selalu ditimpa di semua listener), dan API hanya membacanya dari peer Caddy
  (`PUBLIC_ISOLIR_PROXIES=private`), lalu mencocokkannya dengan `PUBLIC_ISOLIR_TRUSTED_NETS`.
  Alamat NPM, Docker, dan tunnel tidak pernah ada di daftar itu, sehingga lewat NPM/Cloudflare pemanggil
  selalu dianggap tidak dikenal (halaman generik).

Di `.env.production` (rentang contoh `192.0.2.0/24` = pool PPPoE pelanggan):

```ini
ISOLIR_BIND=192.0.2.10                  # IP LAN server ini (BUKAN 0.0.0.0)
ISOLIR_PORT=8082
ISOLIR_ALLOWED_NETS=192.0.2.0/24        # Caddy: dipisah spasi
PUBLIC_ISOLIR_TRUSTED_NETS=192.0.2.0/24 # API: dipisah koma, harus rentang yang sama
```

Lalu `./infra/prod.sh up -d --wait`. Uji dari komputer dengan IP di rentang itu:
`curl -i http://192.0.2.10:8082/isolir` harus `200`; dari IP lain `403`. Pada rute dari router ke
server, **jangan** masquerade lalu lintas pelanggan menuju server ERP (IP sumber harus tetap IP
pelanggan). Pengaturan MikroTik lengkap: [halaman-isolir.md](halaman-isolir.md).

Rate limit memakai Valkey (kunci berprefix `WORKER_QUEUE_PREFIX`, kedaluwarsa otomatis): 60
permintaan/menit untuk `/isolir`, 10 permintaan/5 menit per IP, 10 percobaan/jam per pasangan (ID pelanggan, IP) dan 30
percobaan/jam per ID pelanggan dari semua IP (percobaan yang berhasil dikembalikan) untuk `/cek-tagihan`. Bila Valkey mati, batas jatuh ke memori proses.

### 6.7 Permukaan publik gelombang 4: portal pelanggan & webhook pembayaran

Selain `/isolir` dan `/cek-tagihan`, hanya path berikut yang terbuka tanpa login staf. Semuanya lewat rute
yang sama: **Cloudflare → IP publik → NPM → Caddy di server ini** (Proxy Host domain ERP pada bagian 6.2,
tanpa aturan tambahan di NPM).

| Path | Isi | Perlindungan |
|---|---|---|
| `/portal`, `/portal/*` | Portal pelanggan (paket web kecil terpisah) | Mati bawaan (**Pengaturan → Portal pelanggan**); CSP ketat & `noindex` di Caddy |
| `/api/portal/*` | API portal: OTP, tautan login sekali pakai, sesi pelanggan | 404 selama portal mati; cookie `__Host-omvi_portal` HttpOnly/Secure, cek Origin, batas laju per IP/ID |
| `POST /api/webhooks/payments/:provider` | Notifikasi lunas payment gateway (simulator, Midtrans, Xendit) | Tanda tangan per provider (waktu-konstan), idempoten, badan maks 64 KB |
| `POST /api/webhooks/waha` | Webhook WAHA (status kirim & pesan masuk Kotak Masuk) | HMAC SHA-512; WAHA memanggil `http://api:3100` di jaringan internal, tidak lewat NPM |

- Tombol **Bayar online** di `/isolir`, `/cek-tagihan` dan Beranda portal hanya tampil bila portal **dan**
  payment gateway aktif; semuanya memakai checkout yang sama (portal). Selama gateway mati, halaman hanya
  menampilkan cara bayar dari **Pengaturan → Cara pembayaran**.
- Di **listener isolir `:8082`** tombol itu selalu disembunyikan (API mengembalikan `onlinePayUrl: null` untuk
  permintaan yang alamat TCP aslinya ada di `PUBLIC_ISOLIR_TRUSTED_NETS`), karena `/portal` di sana dialihkan
  kembali ke `/isolir`. Tidak ada perubahan Caddy: kedua listener sudah menulis `X-Omvi-Isolir-Peer`, dan hanya
  lalu lintas `:8082` yang menghasilkan alamat di rentang PPPoE.
- Nama perusahaan dan logo untuk layar login dan halaman publik diambil dari `GET /api/public/brand` dan
  `GET /api/public/company/logo` (tanpa login, cache publik 5 menit, dibatasi laju per IP). Keduanya hanya
  memuat nama perusahaan dan gambar logo yang diunggah di **Pengaturan → Perusahaan**; terjangkau juga lewat
  listener isolir karena berada di bawah `/api/public/*`.
- URL webhook yang didaftarkan di dashboard provider: `https://<domain-erp>/api/webhooks/payments/midtrans`
  atau `.../xendit`. Jangan aktifkan cache Cloudflare untuk `/api/*`.
- Listener isolir `:8082` tetap hanya melayani `/isolir`, `/cek-tagihan` dan `/api/public/*`; pelanggan yang
  diisolir membuka portal lewat data seluler (domain ERP biasa).
- **GenieACS NBI tidak pernah publik.** Hanya port CWMP (TR-069, untuk ONT) yang boleh dipublikasikan, dan
  bawaannya terikat ke `127.0.0.1` (lihat bagian 7, profil `acs`).

Panduan lengkap: [portal-pelanggan.md](portal-pelanggan.md), [payment-gateway.md](payment-gateway.md),
[kotak-masuk-wa.md](kotak-masuk-wa.md).

### Akses dari LAN kantor (tanpa internet)

Cara termudah: DNS lokal (router/Pi-hole) mengarahkan `erp.example.com` ke IP LAN **NPM**; staf di
kantor tetap memakai alamat dan sertifikat yang sama, tanpa keluar ke internet. Bila NPM tidak
tersedia di LAN, pakai CA internal Caddy di bawah.

Login **hanya bisa lewat HTTPS**. Karena `BETTER_AUTH_URL` memakai `https://`, cookie sesi diberi
atribut `Secure` (nama berawalan `__Secure-`) dan browser menolak menyimpannya di halaman
`http://`. Membuka `http://192.0.2.10` akan selalu kembali ke halaman login, jadi jangan menambah
origin `http://...` ke `WEB_ORIGIN`. Untuk LAN, pakai HTTPS dengan CA internal Caddy (tunnel tetap
jalan lewat `caddy:8880`, tidak terpengaruh):

1. DNS lokal: arahkan nama berakhiran `.internal`, mis. `erp.internal`, ke IP LAN server
   (`192.0.2.10`), lewat DNS statis di router kantor atau file hosts di tiap perangkat. Akhiran
   `.internal` membuat Caddy memakai CA internalnya (tanpa Let's Encrypt, tanpa internet).
2. Di `.env.production`:
   ```ini
   SITE_ADDRESS=erp.internal
   CADDY_BIND=192.0.2.10
   WEB_ORIGIN=https://erp.example.com,https://erp.internal
   ```
3. `./infra/prod.sh up -d --wait`. Port 80 mengalihkan ke `https://erp.internal`.
4. Ambil root CA Caddy (dibuat sekali, berlaku ±10 tahun) dan pasang sebagai CA tepercaya di
   perangkat staf. File ini bukan rahasia; kunci privatnya tetap di volume `caddy_data`.
   ```bash
   ./infra/prod.sh exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > omvi-lan-root.crt
   ```
   Nama menu berbeda-beda per perangkat/bahasa, kira-kira:
   - Android: *Settings → Security → Encryption & credentials → Install a certificate → CA
     certificate*
   - Windows: klik dua kali file → *Install Certificate* → *Local Machine* → *Trusted Root
     Certification Authorities*
   - iPhone/iPad: buka file untuk memasang profil, lalu aktifkan di *Settings → General → About →
     Certificate Trust Settings*
5. Buka `https://erp.internal`.

Karena `CADDY_BIND` kini IP LAN, cek kesehatan dari server memakai listener internal (listener tunnel
8880, hanya di dalam container):
`./infra/prod.sh exec caddy wget -qO- http://127.0.0.1:8880/api/health`.

> Root CA ini tersimpan di volume `caddy_data`. Bila volume itu terhapus, Caddy membuat root CA
> baru dan semua perangkat staf harus memasang ulang sertifikatnya.

### HTTPS langsung dengan Caddy (tanpa Cloudflare)

Bila server punya IP publik & port 80/443 diteruskan router: `SITE_ADDRESS=erp.example.com`,
`CADDY_BIND=0.0.0.0`, jalankan `setup.sh` dengan `OPEN_HTTP=1`. Caddy mengambil sertifikat
Let's Encrypt otomatis.

> **Docker melewati ufw.** Port yang dipublikasikan container tetap terbuka walau ufw menolak.
> Karena itu default `CADDY_BIND=127.0.0.1`; ubah hanya bila memang ingin terbuka.

### Peta

Basemap default: tile OpenStreetMap (sudah diizinkan di CSP). Bila memakai `VITE_MAP_STYLE_URL`
(mis. MapTiler), isi juga `CSP_MAP_SOURCES` dengan origin-nya (mis. `https://api.maptiler.com`),
lalu `./infra/prod.sh build && ./infra/prod.sh up -d` (nilai `VITE_*` dibakukan saat build).

## 7. WhatsApp (WAHA) & worker

### WAHA

1. Isi `WAHA_API_KEY` (`openssl rand -hex 24`) dan `WAHA_DASHBOARD_PASSWORD`. **Kunci image WAHA ke versi
   + digest** (keputusan #35/#129; `:latest` hanya untuk uji): pilih versi di Docker Hub, lalu
   ```bash
   docker pull devlikeapro/waha:<versi>
   docker image inspect devlikeapro/waha:<versi> --format '{{index .RepoDigests 0}}'
   ```
   dan isi `WAHA_IMAGE=devlikeapro/waha:<versi>@sha256:<digest>` di `.env.production` (nilai `<versi>` dan
   digest diambil saat deploy; jangan mengarang). Compose lalu menarik persis image itu. Update WAHA = ulangi
   langkah ini dengan versi baru, uji, lalu `./infra/prod.sh up -d waha`.
   Container WAHA dikeraskan (`read_only`, `cap_drop: ALL`, tanpa capability tambahan; yang tertulis hanya
   volume sesi `waha_sessions` dan tmpfs `/tmp`), sudah diuji start dan menjawab `/api/version`.
2. Tambahkan `wa` ke profile: `COMPOSE_PROFILES=tunnel,wa`, lalu `./infra/prod.sh up -d`.
3. Scan QR sekali: buka dashboard sementara (hanya di 127.0.0.1 server):
   ```bash
   ./infra/prod.sh -f infra/docker-compose.waha-dashboard.yml --profile wa up -d waha
   ```
   Dari laptop: `ssh -L 3001:127.0.0.1:3001 omvi@192.0.2.10`, buka `http://localhost:3001/dashboard`,
   scan QR dengan HP yang nomornya dipakai perusahaan.
4. Tutup lagi dashboard-nya: `./infra/prod.sh --profile wa up -d waha`.

API memanggil WAHA di `http://waha:3000` dan WAHA mengirim webhook ke `http://api:3100/api/webhooks/waha`
lewat jaringan internal Docker (tidak lewat internet).

5. Isi `WAHA_WEBHOOK_HMAC_KEY` (`openssl rand -hex 32`, min. 16 karakter). Kunci yang sama dipakai
   WAHA untuk menandatangani webhook dan API untuk memverifikasinya; kosong = webhook ditolak.

### Worker antrean

Service `worker` (apps/worker, image yang sama dengan api, command
`node /app/apps/worker/dist/index.mjs`) ikut berjalan tanpa profile. Worker mengambil pesan dari
antrean `message_outbox` di database dan mengirimnya lewat WAHA dengan jeda acak & batas harian.
Tanpa WAHA (atau selama pengiriman otomatis belum diaktifkan di **Pengaturan → WhatsApp**) pesan
ditahan dengan alasan yang terbaca di menu **Pesan WhatsApp**, lalu dilepas otomatis begitu
penyebabnya beres. Jalankan **satu** instance saja.

Health check worker memakai file heartbeat: worker memperbarui file `$HEALTHCHECK_FILE`
(`/tmp/worker.alive`) tiap ±30 detik selama loop antrean hidup; bila lebih dari 2 menit tidak
diperbarui, container ditandai *unhealthy*. Log: `./infra/prod.sh logs -f worker`.

Worker yang sama juga menjalankan antrean `network-actions` (isolir, buka isolir, sinkron secret
PPPoE di MikroTik). Bawaannya dry-run: perintah tulis hanya dicatat sampai owner mematikan dry-run
dan mengaktifkan mode live per router (lihat `docs/mikrotik.md`).

Sejak gelombang 3 worker yang sama (tanpa service baru) juga menjalankan:

- antrean `billing-jobs`: job harian penagihan zona Asia/Jakarta (isolir jatuh tempo hanya bila
  **Pengaturan → Isolir** bermode otomatis, reminder H-n, kandidat cabut). Jadwalnya dibaca dari
  pengaturan `billing_jobs` dan `reminders` tiap 60 detik tanpa restart; riwayat di tabel `job_runs`
  dan menu **Penagihan → Riwayat job**. Isolir otomatis tetap lewat antrean `network-actions`.
- antrean `olt-actions`: provisioning ONU, reboot/WiFi/hapus ONU, dan rotasi password PPPoE lewat
  telnet/SSH ke OLT ZTE di LAN (jaringan `edge`). Bawaannya dry-run: perintah hanya dicatat sampai
  owner mematikan `zte.dryRun` di Pengaturan **dan** menyalakan mode live per OLT. Worker butuh
  `OMVI_ENCRYPTION_KEY` yang sama dengan API (kredensial OLT & password PPPoE baru terenkripsi).
  Langkah router pada rotasi tetap lewat `network-actions` (`sync_secret`), setelah ONU terverifikasi.

Sejak gelombang 4 worker yang sama (tetap tanpa service baru) juga menjalankan:

- **kunci sesi OLT lintas proses** di Valkey (`olt-lock.ts`, prefix `WORKER_QUEUE_PREFIX`) untuk semua jalur
  sesi CLI OLT (provisioning, aksi ONU jarak jauh, rotasi PPPoE, ganti WiFi dari portal), dan **penyapu**
  `olt_action_runs` yang macet tiap menit (aksi tulis macet digagalkan "hasil tidak pasti", tidak pernah dikirim ulang);
- antrean `hotspot-actions`: kirim/tarik voucher hotspot dan baca pemakaian (job `hotspot-usage-tick` tiap 60 dtk),
  dry-run sampai `mikrotik.dryRun` mati dan router live;
- antrean `acs-actions` (GenieACS): sinkron perangkat berkala dan refresh/reboot/ganti WiFi; tidak ada permintaan
  ke GenieACS sebelum dinyalakan di **Pengaturan → GenieACS**;
- antrean `alarm-engine`: mesin alarm NOC tiap interval poll (kunci advisory Postgres), tiket otomatis dan pesan
  ALARM_NOC / ALARM_NOC_PULIH; diam selama poller NOC mati. Membaca status perangkat dari Valkey dengan
  prefix `NOC_KEY_PREFIX` (opsional, bawaan `noc`, harus sama dengan poller);
- antrean `inbox-retention`: hapus pesan Kotak Masuk WA yang lewat masa simpan, tiap malam 03:30 WIB;
- antrean `payment-gateway-jobs`: kedaluwarsa QR/VA tiap menit, cek status ke provider tiap 5 menit (hanya bila
  kunci live tersimpan) dan rekonsiliasi harian 00:10 WIB.

Semua antrean berbagi heartbeat dan berhenti rapi saat container dihentikan (`stop_grace_period` 30 dtk).

### GenieACS (profil `acs`, dipasang di VLAN manajemen ONT)

GenieACS (TR-069) **akan dipasang** (keputusan #119) dan dijalankan lewat compose profile `acs`; integrasinya di
ERP tetap **mati** sampai dinyalakan di **Pengaturan → GenieACS**. Image dibangun **lokal** dari paket npm resmi
`genieacs@1.2.13` (versi dikunci, keputusan #121) dan diarsipkan ke NAS; container `genieacs` (cwmp, nbi, fs)
dan `mongodb` ada di jaringan internal `acs`/`acsdb`. Hanya CWMP (7547) yang dipublikasikan; NBI hanya dijangkau
worker.

1. Di `.env.production`: `COMPOSE_PROFILES=acs` (tambahkan ke profile lain, mis. `wa,acs`) dan
   **`ACS_CWMP_BIND=<IP server di VLAN manajemen ONT>`**, mis. `192.0.2.50` (bukan `0.0.0.0`; preflight GAGAL
   bila `0.0.0.0`). `GENIEACS_JWT_SECRET` hanya untuk profil `acs-ui`.
2. **Batasi port 7547 hanya dari rentang ONT** di MikroTik/firewall. Port yang dipublikasikan Docker **melewati
   ufw**, jadi ufw saja tidak cukup. Contoh aturan di MikroTik (rentang ONT `192.0.2.64/26`, server `192.0.2.50`):
   ```
   /ip firewall filter add chain=forward action=accept protocol=tcp dst-address=192.0.2.50 dst-port=7547 src-address=192.0.2.64/26 comment="ACS: hanya ONT"
   /ip firewall filter add chain=forward action=drop protocol=tcp dst-address=192.0.2.50 dst-port=7547 comment="ACS: selain ONT ditolak"
   ```
   Taruh sebelum aturan accept umum. Jangan mengarahkan 7547 lewat NPM/Cloudflare.
3. Bangun, arsipkan, jalankan:
   ```bash
   ./infra/prod.sh build genieacs-cwmp                       # butuh internet sekali (npm); versi dikunci GENIEACS_VERSION
   ./infra/prod.sh acs-image-archive /mnt/nas-omvi/acs-image # docker save + gzip + .sha256 ke folder NAS
   ./infra/prod.sh up -d --wait && ./infra/prod.sh ps        # mongodb, genieacs-cwmp/nbi/fs harus healthy
   ```
   Server baru / image hilang: `./infra/prod.sh acs-image-restore /mnt/nas-omvi/acs-image/omvi-genieacs-1.2.13.tar.gz`
   (memeriksa checksum lalu `docker load`; compose memakai `pull_policy: never` untuk image ini).
4. **Uji dengan SATU ONT milik kantor dulu** (bukan pelanggan): arahkan ACS URL ONT itu ke
   `http://192.0.2.50:7547`, nyalakan integrasi di Pengaturan, uji **hanya-baca** (tes koneksi, sinkron, kartu
   Perangkat ACS), lalu **dry-run** ganti WiFi, dan **baru setelah itu** owner menyalakan `liveWrites`.
   Langkah lengkap & verifikasi lapangan: [genieacs.md](genieacs.md).

### Poller NOC

Service `poller` (apps/poller, image yang sama dengan api, command
`node /app/apps/poller/dist/index.mjs`) ikut berjalan tanpa profile, tetapi **tidak menghubungi
perangkat apa pun** sampai diaktifkan di **Pengaturan → Poller NOC**. Saat aktif, poller membaca
status & redaman ONU lewat SNMP v2c ke OLT (UDP 161) dan sesi/traffic PPPoE lewat API MikroTik
(8728/8729), hanya perintah baca, lalu menyimpannya ke TimescaleDB dan status perangkat ke Valkey
(prefix `NOC_KEY_PREFIX`, bawaan `noc`; harus sama dengan API).

- Server harus bisa menjangkau OLT & router di LAN; poller memakai jaringan `edge` (bukan internal).
- Jalankan **satu** instance saja (patokan counter traffic & backoff disimpan per proses).
- Health check memakai heartbeat `/tmp/poller.alive` seperti worker. Batas memori:
  `POLLER_MEM_LIMIT` (bawaan 256m). Log: `./infra/prod.sh logs -f poller`.
- Sebelum mengaktifkan, verifikasi OID SNMP OLT (panduan `docs/noc-verifikasi-snmp.md`):

```bash
./infra/prod.sh run --rm --no-deps poller node /app/apps/poller/dist/verify-snmp.mjs --olt <nama>
```

## 8. Upgrade

**Sebelum menyentuh server** (dua syarat wajib, keputusan #155 dan #144):

1. **CI hijau untuk commit yang akan dipasang.** Buka GitHub → Actions untuk commit/`main` itu dan pastikan
   **semua job hijau, termasuk E2E** (E2E tidak wajib sebagai syarat merge, tetapi wajib hijau sebelum server
   diperbarui). Ada job merah atau belum selesai = **jangan update**; cari penyebabnya dulu.
2. `./infra/prod.sh preflight` **tanpa satu pun GAGAL**; PERINGATAN dibaca satu per satu. Wajib sebelum setiap update
   besar (mayor Postgres, perubahan compose/Caddyfile/`.env.production`, migrasi besar, perubahan jaringan).
   Update kecil (perbaikan teks/tampilan) cukup memenuhi syarat 1 dan backup.

Baca juga catatan pembaruan rilis: bila meminta seed ulang atau langkah khusus, ikuti catatan itu (seed tidak
diulang di tiap update).

```bash
cd /opt/omvi
sudo systemctl start omvi-backup     # backup dulu ke NAS (lihat bagian 9); cek: journalctl -u omvi-backup
git pull
./infra/prod.sh preflight            # tanpa GAGAL (wajib untuk update besar)
./infra/prod.sh build --pull         # --pull: sekalian ambil base image terbaru (patch keamanan)
./infra/prod.sh pull --ignore-buildable   # image pihak ketiga (postgres, valkey, waha, cloudflared bila dipakai)
./infra/prod.sh up -d --wait         # migrasi database berjalan otomatis sebelum api start
./infra/prod.sh ps
docker image prune -f                # hapus image lama yang tidak terpakai
```

- Migrasi database hanya maju. Untuk kembali ke versi lama setelah migrasi, restore backup
  (bagian 9) lalu `git checkout <versi lama>` + build.
- **Jangan** mengganti versi mayor PostgreSQL (`POSTGRES_IMAGE`, mis. pg18 → pg19) dengan cara
  ini: data lama tidak terbaca versi baru. Upgrade mayor = backup → stack baru → restore.
- Update keamanan Docker Engine: `sudo apt update && sudo apt upgrade` saat jam sepi (container
  tetap jalan berkat `live-restore`). Update kernel dari unattended-upgrades memunculkan notifikasi
  reboot yang menunggu persetujuan NOC (bagian 10).

## 9. Backup ke NAS & restore

Backup berjalan **tiap malam pukul 02:00 WIB** (systemd timer, jam tidak produktif) ke repo
**restic** di NAS kantor. NAS dikelola pemilik dan mencerminkan seluruh isi backup. Satu snapshot
berisi:

| Isi | Lokasi di server | Keterangan |
|---|---|---|
| Dump database | `/srv/omvi/backups/db/omvi.dump` (staging) | `pg_dump` format custom + jumlah baris tiap tabel dari snapshot transaksi yang sama |
| **File upload** | `OMVI_STORAGE_DIR` = `/srv/omvi/storage` | Foto lapangan, KTP, bukti transfer. Ada di **disk lokal server** (bind mount ke `/app/storage` di container `api`), tidak di NAS; backup menyalinnya ke NAS |
| **`.env.production`** | `/opt/omvi/.env.production` | Berisi `OMVI_ENCRYPTION_KEY`: tanpa kunci ini password PPPoE/perangkat di dump tidak bisa dibaca |
| Catatan backup | `db/backup-info.txt` | Waktu, versi kode, ukuran, jumlah file |

- Retensi bisa diatur di `backup.env`: default **7 harian, 4 mingguan, 12 bulanan** (`KEEP_DAILY`,
  `KEEP_WEEKLY`, `KEEP_MONTHLY`). restic mengenkripsi, mengompresi, dan mendeduplikasi.
- Hasil tiap backup ditulis ke `/srv/omvi/host-status/backup-status.json` dan tampil di aplikasi
  (menu **Status Server**, untuk owner/super admin/admin/NOC): waktu sukses terakhir, ukuran, jumlah
  file, dan pesan error bila gagal. Backup yang tidak sukses lebih dari 36 jam ditandai terlambat.
- Uji restore mingguan (Minggu 04:00): snapshot terbaru direstore ke container Postgres sementara
  tanpa jaringan, lalu jumlah baris tiap tabel, jumlah migrasi, checksum tabel bisnis, dan sampel file
  storage (ukuran + sha256) dicocokkan dengan catatan saat backup; keberadaan `.env.production` di
  snapshot juga dicek. Database produksi tidak disentuh. Latihan **bulanan** (restore lokal dengan
  pengukuran RTO) dan cara membaca hasilnya: [backup-restore.md](backup-restore.md).
- `.env.production` ada di NAS bersama dump yang berisi data terenkripsi. Repo restic sendiri
  terenkripsi dengan password restic; **simpan password restic terpisah** dari NAS (password
  manager), jangan hanya di server.

### Menghubungkan NAS

Pilih **satu** cara. SFTP paling disarankan (tanpa mount, aman untuk penguncian restic); NFS juga
baik. SMB berfungsi, tetapi paling rewel untuk repo restic.

**A. SFTP/SSH ke NAS** (NAS harus mengaktifkan SSH/SFTP)

```bash
# 1. Kunci SSH khusus backup di server (tanpa passphrase, milik root)
sudo ssh-keygen -t ed25519 -N '' -f /etc/omvi/nas_ed25519 -C omvi-backup
sudo cat /etc/omvi/nas_ed25519.pub     # daftarkan di user "omvi-backup" di NAS (authorized_keys)

# 2. Alias SSH untuk root (pin host key supaya aman dari penyamaran)
sudo tee -a /root/.ssh/config <<'KONFIG'
Host nas-omvi
  HostName 192.0.2.20
  User omvi-backup
  IdentityFile /etc/omvi/nas_ed25519
  StrictHostKeyChecking yes
  UserKnownHostsFile /etc/omvi/nas_known_hosts
KONFIG
sudo ssh-keyscan -t ed25519 192.0.2.20 | sudo tee /etc/omvi/nas_known_hosts   # periksa fingerprint-nya di NAS
sudo ssh nas-omvi true && echo "login NAS berhasil"
```

Di `/etc/omvi/backup.env`: `RESTIC_REPOSITORY=sftp:nas-omvi:/volume1/omvi-backup/restic`
(`BACKUP_REQUIRE_MOUNT` dibiarkan kosong).

**B. NFS** (folder yang di-share dari NAS, izinkan IP server)

```bash
sudo mkdir -p /mnt/nas-omvi
echo '192.0.2.20:/volume1/omvi-backup /mnt/nas-omvi nfs4 _netdev,nofail,x-systemd.automount,x-systemd.idle-timeout=120 0 0' | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount /mnt/nas-omvi && df -h /mnt/nas-omvi
```

**C. SMB/CIFS**

```bash
sudo mkdir -p /mnt/nas-omvi
sudo sh -c 'umask 077; printf "username=omvi-backup\npassword=GANTI-DI-SINI\n" > /etc/omvi/nas-credentials'
echo '//192.0.2.20/omvi-backup /mnt/nas-omvi cifs credentials=/etc/omvi/nas-credentials,vers=3.0,uid=0,gid=0,file_mode=0600,dir_mode=0700,_netdev,nofail,x-systemd.automount,x-systemd.idle-timeout=120 0 0' | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount /mnt/nas-omvi && df -h /mnt/nas-omvi
```

Untuk cara B dan C isi di `/etc/omvi/backup.env`:

```ini
RESTIC_REPOSITORY=/mnt/nas-omvi/restic
BACKUP_REQUIRE_MOUNT=/mnt/nas-omvi
```

`BACKUP_REQUIRE_MOUNT` **wajib** untuk mount: bila NAS mati/mount gagal, backup dibatalkan dan
statusnya "gagal" di aplikasi. Tanpa itu restic diam-diam menulis ke folder kosong di disk lokal
sampai penuh.

### Memasang backup

```bash
# 1. Konfigurasi & password (di luar repo, hanya root)
sudo install -d -m 700 /etc/omvi
sudo install -m 600 /opt/omvi/infra/backup/backup.env.example /etc/omvi/backup.env
sudo sh -c 'umask 077; openssl rand -base64 32 > /etc/omvi/restic-password'
sudo cat /etc/omvi/restic-password     # SIMPAN di password manager sekarang

# 2. Hubungkan NAS (bagian "Menghubungkan NAS" di atas), lalu isi RESTIC_REPOSITORY dll.
sudo nano /etc/omvi/backup.env

# 3. Inisialisasi repo restic (sekali)
sudo bash -c 'set -a; . /etc/omvi/backup.env; set +a; restic init'

# 4. Coba manual, lalu pasang timer
sudo /opt/omvi/infra/backup/backup.sh
sudo /opt/omvi/infra/backup/restore-test.sh
sudo cp /opt/omvi/infra/backup/systemd/omvi-*.service /opt/omvi/infra/backup/systemd/omvi-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now omvi-backup.timer omvi-restore-test.timer
systemctl list-timers 'omvi-*'
```

Unit systemd mengasumsikan repo di `/opt/omvi`; sesuaikan `ExecStart` bila berbeda. Bila server mati
saat 02:00, backup dijalankan begitu server menyala lagi (`Persistent=true`).

Repo di **Google Drive/OneDrive (rclone)**, S3/R2/B2, atau server SFTP lain juga didukung sebagai
tujuan tambahan: lihat contoh `RESTIC_REPOSITORY` di `backup.env.example`.

Pantau hasilnya: menu **Status Server** di aplikasi, `journalctl -u omvi-backup -n 50`, dan
`journalctl -u omvi-restore-test -n 80`. Agar kegagalan langsung ketahuan di luar aplikasi, isi
`BACKUP_PING_URL` / `RESTORE_TEST_PING_URL` dengan URL monitor (mis. healthchecks.io); skrip
mengirim ping start/sukses/gagal.

Perintah restic yang berguna (sebagai root, setelah memuat konfigurasi):

```bash
sudo -i
set -a; . /etc/omvi/backup.env; set +a
restic snapshots --tag omvi            # daftar backup
restic stats latest                    # ukuran
restic unlock                          # bila ada lock basi setelah backup terputus
```

### Restore darurat (server rusak / pindah server)

Yang dibutuhkan: password restic (dari password manager), akses ke NAS (SFTP/mount), dan
`.env.production` lama (**terutama `OMVI_ENCRYPTION_KEY` yang sama**): ada di snapshot backup
(`/root/restore/opt/omvi/.env.production` setelah langkah 2) atau di password manager.

```bash
# 1. Server baru: bagian 3 & 4 (setup.sh, clone, .env.production berisi nilai LAMA), lalu
#    pasang /etc/omvi/backup.env, restic-password, kunci SSH/mount NAS seperti di atas.
#    .env.production lama dapat diambil dari snapshot (langkah 2), lalu: cp ... /opt/omvi/.env.production

# 2. Ambil backup terbaru (sebagai root)
sudo -i
set -a; . /etc/omvi/backup.env; set +a
restic snapshots --tag omvi
restic restore latest --tag omvi --target /root/restore
ls /root/restore/srv/omvi/backups/db/        # omvi.dump, row-counts.tsv, backup-info.txt
ls -l /root/restore/opt/omvi/.env.production  # konfigurasi + kunci enkripsi (mode 600!)
exit

# 3. Postgres saja, database masih kosong
cd /opt/omvi
./infra/prod.sh build
./infra/prod.sh up -d --wait postgres

# 4. Restore (TimescaleDB wajib diapit pre_restore / post_restore)
./infra/prod.sh exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS timescaledb" -c "SELECT timescaledb_pre_restore()"'
# Dump dialirkan lewat stdin (filesystem container Postgres read-only; /tmp hanya tmpfs kecil di RAM)
sudo cat /root/restore/srv/omvi/backups/db/omvi.dump | ./infra/prod.sh exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error'
./infra/prod.sh exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT timescaledb_post_restore()"'

# 5. File upload
sudo rsync -a /root/restore/srv/omvi/storage/ /srv/omvi/storage/
sudo chown -R 10001:10001 /srv/omvi/storage

# 6. Jalankan semuanya, cek, lalu hapus /root/restore
./infra/prod.sh up -d --wait
sudo rm -rf /root/restore
```

Restore ke server yang **sama** (mis. data terhapus tidak sengaja): hentikan aplikasi dulu
(`./infra/prod.sh stop api worker poller caddy`), kosongkan database, lalu langkah 4-6:

```bash
./infra/prod.sh exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
```

> `pg_dump` mencetak peringatan *circular foreign-key constraints ... continuous_agg*: itu normal
> untuk TimescaleDB dan ditangani oleh `timescaledb_pre_restore()`.

## 10. Update kernel & reboot (persetujuan NOC)

`unattended-upgrades` memasang update keamanan Ubuntu otomatis, tetapi **tidak pernah me-reboot
server sendiri**. Update kernel baru berlaku setelah reboot, dan reboot mematikan layanan
beberapa menit, jadi reboot hanya dilakukan setelah NOC menyetujui:

1. Update kernel terpasang → Ubuntu membuat `/var/run/reboot-required`.
2. Pemantau di host (`omvi-reboot-watch.timer`, tiap 5 menit) mendeteksinya dan menulis status
   `/srv/omvi/host-status/reboot-status.json` (dibaca aplikasi lewat mount read-only).
3. Aplikasi menampilkan chip kuning **"Server perlu reboot"** di bilah atas kepada NOC, owner, dan super admin
   (di bawah lebar `sm` hanya ikonnya; juga di menu **Status Server**) dan mengantrekan pesan WhatsApp
   **ALARM_NOC** ke grup NOC lewat layanan pesan yang ada. Selama pengiriman otomatis WhatsApp mati (default),
   pesan **ditahan** (terlihat di menu **Pesan WhatsApp**) dan chip tetap tampil. Pastikan grup tujuan
   `noc_group` punya chat ID.
4. Pengguna NOC menekan **"Setujui reboot malam ini"** (tercatat di audit log). Aplikasi menulis
   `/srv/omvi/host-approval/reboot-approval.txt`.
5. Pemantau memvalidasi persetujuan, lalu me-reboot server pada **jendela pemeliharaan**
   (default mulai **02:30 WIB selama 150 menit**), **setelah backup malam selesai** (reboot ditunda
   selama `omvi-backup`/`omvi-restore-test` berjalan). Setelah boot, container menyala otomatis
   (`restart: unless-stopped`) dan chip hilang.

NOC dapat membatalkan persetujuan dari menu **Status Server** sebelum jendela reboot dimulai.

### Keamanan pertukaran host ↔ container

Container **tidak bisa menjalankan apa pun di host**: tidak ada `docker.sock`, tidak ada mount selain
storage dan dua folder ini.

| Folder | Penulis | Container |
|---|---|---|
| `/srv/omvi/host-status` | skrip host (root) | **read-only** (JSON, divalidasi zod, maks 16 KB, symlink ditolak) |
| `/srv/omvi/host-approval` | API (satu berkas) | tulis; skrip host memvalidasinya ulang |

Berkas persetujuan berisi tepat 4 baris (`omvi-reboot-approval v1`, `request_id`, `approved_epoch`,
`approved_by`) dan **tidak pernah dieksekusi atau di-source**, hanya dicocokkan dengan regex ketat.
Persetujuan hanya berlaku untuk `request_id` yang dibuat pemantau pada boot yang sama (tidak bisa
disiapkan sebelumnya atau dipakai ulang), tidak boleh dari masa depan, kedaluwarsa setelah 48 jam,
dan dihapus setelah dipakai. Kemungkinan terburuk bila container diretas: server di-reboot pada
jendela pemeliharaan berikutnya, hanya bila memang ada reboot tertunda.

### Memasang pemantau reboot

```bash
sudo install -m 600 /opt/omvi/infra/server/host.env.example /etc/omvi/host.env   # opsional: ubah jendela reboot
sudo cp /opt/omvi/infra/server/systemd/omvi-reboot-watch.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now omvi-reboot-watch.timer
sudo systemctl start omvi-reboot-watch && cat /srv/omvi/host-status/reboot-status.json
```

`state` harus `none`. Pastikan `OMVI_HOST_STATUS_DIR` / `OMVI_HOST_APPROVAL_DIR` di `.env.production`
sama dengan `HOST_STATUS_DIR` / `HOST_APPROVAL_DIR` di `/etc/omvi/host.env` (default sudah sama), lalu
`./infra/prod.sh up -d` agar mount terpasang.

Pengaturan di `/etc/omvi/host.env`: `REBOOT_WINDOW_START` (default `02:30`), `REBOOT_WINDOW_MINUTES`
(150), `APPROVAL_MAX_AGE_HOURS` (48), `REBOOT_BLOCKING_UNITS`. Jendela yang terlalu mepet dengan
backup (02:00) tetap aman karena reboot menunggu backup selesai.

Uji tanpa reboot sungguhan: `sudo touch /var/run/reboot-required` memunculkan chip "Server perlu reboot" di bilah atas dalam ±5
menit; **jangan** menyetujui di server produksi saat mencoba. Hapus lagi dengan
`sudo rm /var/run/reboot-required` (pemantau mengembalikan status ke `none`). Log:
`journalctl -u omvi-reboot-watch -n 50`.

Reboot manual di luar alur ini tetap bisa (`sudo reboot`); setelah itu status kembali `none` sendiri.

## 11. Rotasi kunci & password

Lakukan backup dulu (`sudo systemctl start omvi-backup`) sebelum rotasi apa pun. Setelah
mengubah `.env.production`, `./infra/prod.sh up -d` membuat ulang container yang terdampak.

| Rahasia | Langkah | Dampak |
|---|---|---|
| `BETTER_AUTH_SECRET` | ganti nilai, `./infra/prod.sh up -d` | semua pengguna harus login ulang |
| `POSTGRES_PASSWORD` | lihat di bawah | jeda singkat |
| `VALKEY_PASSWORD` | ganti nilai (`openssl rand -hex 32`), `./infra/prod.sh up -d` (Valkey, api, worker, poller dibuat ulang bersama; password Valkey tidak disimpan di data) | antrean terputus beberapa detik; job di antrean tetap ada (AOF) |
| `OMVI_ENCRYPTION_KEY` | lihat di bawah (pakai skrip) | api/worker berhenti sebentar |
| `WAHA_API_KEY` | ganti nilai, `./infra/prod.sh up -d` | WAHA & api dibuat ulang |
| `CLOUDFLARE_TUNNEL_TOKEN` | Zero Trust → Tunnels → tunnel → *Refresh token*, ganti nilai, `./infra/prod.sh up -d cloudflared` | tunnel tersambung ulang |
| Password restic | `restic key add` (password baru), ganti isi `/etc/omvi/restic-password`, `restic key list`, `restic key remove <ID lama>` | tidak ada |
| SSH key admin | tambah key baru di `~/.ssh/authorized_keys`, uji login, hapus key lama | tidak ada |

**Password database**

```bash
./infra/prod.sh exec postgres psql -U omvi -d omvi -c '\password omvi'   # ketik password baru (hex)
nano .env.production                                                     # POSTGRES_PASSWORD = password baru
./infra/prod.sh up -d --wait
```

**Kunci enkripsi kredensial (`OMVI_ENCRYPTION_KEY`)**

Skrip `rotate-encryption-key` mengenkripsi ulang semua kolom kredensial (`*_enc`) dalam satu
transaksi: berhasil semua atau tidak ada yang berubah. Default hanya simulasi.

```bash
openssl rand -base64 32          # kunci BARU: simpan di password manager sekarang
read -rs OMVI_ENCRYPTION_KEY_NEW && export OMVI_ENCRYPTION_KEY_NEW   # tempel kunci baru, Enter

./infra/prod.sh stop api worker poller
./infra/prod.sh run --rm --no-deps -e OMVI_ENCRYPTION_KEY_NEW api node dist/rotate-encryption-key.mjs          # simulasi
./infra/prod.sh run --rm --no-deps -e OMVI_ENCRYPTION_KEY_NEW api node dist/rotate-encryption-key.mjs --apply  # terapkan

nano .env.production             # OMVI_ENCRYPTION_KEY = kunci baru
./infra/prod.sh up -d --wait
unset OMVI_ENCRYPTION_KEY_NEW
```

**Simpan kunci lama** selama masih ada backup yang dibuat sebelum rotasi (default 12 bulan):
backup lama hanya bisa dibaca dengan kunci lama.

## 12. Pemecahan masalah

Mulai selalu dari: `./infra/prod.sh ps` lalu `./infra/prod.sh logs --tail 200 <service>`.

| Gejala | Penyebab & solusi |
|---|---|
| `Env file tidak ditemukan` | Belum ada `.env.production` di root repo (bagian 4) |
| `required variable POSTGRES_PASSWORD is missing` | Isi `POSTGRES_PASSWORD` di `.env.production` |
| `required variable VALKEY_PASSWORD is missing` | Isi `VALKEY_PASSWORD` (`openssl rand -hex 32`); wajib di produksi |
| Log api/worker/poller: `NOAUTH` / `WRONGPASS` dari Valkey | `VALKEY_PASSWORD` berubah tetapi container belum dibuat ulang: `./infra/prod.sh up -d`. Cek manual: `./infra/prod.sh exec valkey valkey-cli ping` harus `PONG` |
| Perintah di container Postgres/Valkey/WAHA gagal `Read-only file system` | Disengaja (pengerasan, bagian 1). Alirkan data lewat stdin/stdout, jangan menulis ke filesystem container; hanya `/tmp` (tmpfs kecil) dan volume data yang bisa ditulis |
| `bind source path does not exist: /srv/omvi/storage` | Jalankan `setup.sh`, atau `sudo install -d -m 750 -o 10001 -g 10001 /srv/omvi/storage` |
| api tidak start, `migrate` *Exited (1)* | `./infra/prod.sh logs migrate`: migrasi gagal; perbaiki penyebabnya lalu `up -d` lagi |
| api *unhealthy*, log `Konfigurasi .env tidak valid` | Variabel wajib kosong/salah format (mis. kunci bukan 32 byte base64) |
| Gagal menyimpan foto: `EACCES` | `sudo chown -R 10001:10001 /srv/omvi/storage` |
| Browser: 502 Bad Gateway | api mati / restart: `./infra/prod.sh logs api` |
| Login gagal / `Invalid origin` / CORS | `BETTER_AUTH_URL` & `WEB_ORIGIN` harus sama persis dengan URL di browser (https, tanpa `/` di akhir) |
| Login berhasil tapi langsung kembali ke halaman login | Dibuka lewat `http://`: cookie sesi `Secure` ditolak browser. Pakai HTTPS (bagian 6, *Akses dari LAN kantor*) |
| Upload gagal `413` | Perbesar `CADDY_MAX_BODY` (lalu `./infra/prod.sh up -d caddy`) **dan** `client_max_body_size` di tab Advanced proxy host NPM |
| Impor Data: unggahan `413` | Bila jawabannya JSON dengan `code` `file_too_large` atau `body_too_large`, itu batas aplikasi (5 MiB per berkas), bukan proxy: kecilkan berkasnya atau pakai CLI (`corepack pnpm migrate:sheets`). `413` tanpa JSON: batas NPM atau Caddy terlalu kecil (minimal 6 MiB, lihat bagian 6.2) |
| Impor Data: `busy` atau `parse_aborted` terus-menerus | `busy` = ada run lain (satu simulasi atau penyimpanan sekaligus di seluruh server) atau tabel sedang dikunci proses lain; coba lagi. `parse_aborted` = pembaca berkas dihentikan (lebih dari 20 detik atau heap 160 MB); berkasnya terlalu rumit |
| Lewat NPM: `403 Forbidden` dari Caddy | Alamat NPM belum ada di `TRUSTED_PROXY` di `.env.production` (default `127.0.0.1` menolak semua); isi IP NPM lalu `./infra/prod.sh up -d caddy` |
| NPM: 502 / timeout ke server ERP | `NPM_BIND` harus IP LAN server (bukan `127.0.0.1`), `ufw status` mengizinkan IP NPM ke port 8081, `./infra/prod.sh ps` caddy healthy |
| Audit log & rate limit melihat IP NPM/Cloudflare, bukan pengunjung | Bagian 6.3 (`set_real_ip_from` Cloudflare di NPM) atau `CLIENT_IP_HEADER`; `TRUSTED_PROXY` harus IP NPM yang sebenarnya |
| Peta kosong, konsol browser: *Content Security Policy* | Isi `CSP_MAP_SOURCES` dengan origin tile/style, `up -d caddy` |
| Situs tidak terbuka lewat domain | NPM: cek proxy host (IP LAN server & port 8081), sertifikat, DNS Cloudflare. Tunnel: `./infra/prod.sh logs cloudflared`; cek token & Public Hostname mengarah ke `caddy:8880` |
| Login sering `Too many requests` untuk semua pengguna | Public Hostname tunnel harus ke `caddy:8880`, bukan `caddy:80` (di port 80 header IP klien tidak dipercaya) |
| Antrean error `OOM command not allowed` | Valkey penuh: naikkan `VALKEY_MAXMEMORY` & `VALKEY_MEM_LIMIT`, cek job yang menumpuk |
| Postgres `could not resize shared memory segment` | Naikkan `shm_size` postgres di compose |
| Container sering restart (OOM) | `docker stats`; naikkan `*_MEM_LIMIT` di `.env.production` |
| Disk penuh | `docker system df`, `docker image prune -f`, `journalctl --vacuum-size=500M` |
| Jam/tanggal salah | `timedatectl`; `chronyc tracking` |
| Backup gagal | Menu **Status Server** atau `journalctl -u omvi-backup -n 100`. "NAS belum ter-mount": `mount /mnt/nas-omvi`, cek kabel/NAS menyala. SFTP: `sudo ssh nas-omvi true`. Repo terkunci → `restic unlock`. rclone → `rclone lsd gdrive: --config /etc/omvi/rclone.conf` |
| Menu Status Server: "belum terpasang" / data kosong | `/srv/omvi/host-status` belum ada atau `OMVI_HOST_STATUS_DIR` salah (jalankan `setup.sh`, `./infra/prod.sh up -d`); backup belum pernah jalan |
| Chip "Server perlu reboot" ada tetapi tombol setujui gagal 503 | Pemantau reboot mati (`systemctl status omvi-reboot-watch.timer`) atau folder `host-approval` tidak bisa ditulis (`ls -ld /srv/omvi/host-approval` harus milik uid 10001) |
| Sudah disetujui tetapi server tidak reboot | Reboot hanya di jendela pemeliharaan (default 02:30-05:00 WIB) dan menunggu backup selesai; lihat `blocked_by` di `reboot-status.json` & `journalctl -u omvi-reboot-watch` |
| Uji restore: tabel `BEDA` / `HILANG` | Backup tidak utuh: jalankan backup manual, ulangi uji; bila tetap, periksa log `pg_dump` |
| SSH terblokir fail2ban | Dari konsol server: `sudo fail2ban-client set sshd unbanip <IP>` |

Masuk ke database untuk pemeriksaan: `./infra/prod.sh exec postgres psql -U omvi -d omvi`.

## 13. Catatan untuk pengembang

**Build produksi app server.** `tools/bundle.mjs` (esbuild) membundel entry TypeScript menjadi
file `.mjs` mandiri: import tanpa ekstensi, paket workspace `@omvi/*`, dan semua dependensi npm
ikut masuk, sehingga image runtime tidak membawa `node_modules` maupun dev dependency.

```bash
corepack pnpm --filter @omvi/api build    # -> apps/api/dist/{index,migrate,seed,create-admin,healthcheck,rotate-encryption-key,sheet-parse-child}.mjs
corepack pnpm --filter @omvi/api start    # node dist/index.mjs
```

**Pembaca berkas menu Impor Data.** Berkas `.xlsx` yang diunggah dibaca di proses anak (`fork`) dari `dist/sheet-parse-child.mjs`, yang dibangun bersama `index.mjs` dan
ikut tersalin karena Dockerfile menyalin seluruh `apps/api/dist`. Proses anak berumur satu berkas, heap-nya dibatasi 160 MB (`--max-old-space-size`), dihentikan paksa setelah 20 detik,
dan lingkungannya hanya `NODE_ENV` (tanpa `DATABASE_URL` atau kunci enkripsi). Ia memakai memori container `api` (batas bawaan 768 MB, `API_MEM_LIMIT`) selama membaca. Pengukuran pada bundel
produksi (Node 24, Windows, berkas sintetis acak): API diam sekitar 100 MB; dua sesi penuh (600.000 sel di memori) sekitar 178 MB dengan puncak proses 213 MB; proses anak puncak 124 MB
untuk berkas 4,78 MiB dengan 100.000 sel. Jumlahnya sekitar 340 MB di kasus terburuk, jadi batas 768 MB cukup; angka di Linux bisa lain, ukur ulang bila batas diubah (`docker stats` saat mengunggah). Rinciannya
ada di [migrasi.md](migrasi.md#ukuran-memori-dan-waktu). Sesi impor hidup di memori satu proses API: jalankan satu instance `api`, dan restart API menghapus unggahan yang belum disimpan.

**Menambah app server baru** (`apps/worker` dan `apps/poller` sudah memakai pola ini):

1. Di `apps/<nama>/package.json`:
   ```json
   "build": "node ../../tools/bundle.mjs src/index.ts",
   "start": "node --enable-source-maps dist/index.mjs"
   ```
2. Tidak perlu mengubah Dockerfile: semua `apps/*/dist` (selain web) otomatis disalin ke image
   `omvi/api` di `/app/apps/<nama>/dist`.
3. Di `infra/docker-compose.prod.yml`, salin service `worker` dan ganti `command` (contoh: service
   `poller` dengan `["node", "/app/apps/poller/dist/index.mjs"]`). Tambahkan juga ke daftar service
   di `apps/api/test/deploy-config.test.ts`.
4. Proses tanpa HTTP memakai health check heartbeat: set `HEALTHCHECK_FILE` dan perbarui file itu
   berkala dari proses (contoh: `apps/worker/src/heartbeat.ts`, logika cek di
   `apps/api/src/lib/healthcheck.ts`).
5. Tangani `SIGTERM` (tutup koneksi, selesaikan job berjalan) seperti `apps/api/src/index.ts`.

Modul native (`.node`) tidak bisa dibundel. Bila sebuah dependensi wajib native, tandai dengan
`--external <paket>` di skrip build dan pasang paket itu di stage `api` Dockerfile. Dependensi
native opsional (mis. `pg-native`, `msgpackr-extract`) cukup dibiarkan: library-nya memakai
versi JavaScript bila modul native tidak ada. `tools/bundle.mjs` gagal bila ada paket terpasang
yang tidak ikut terbundel, sehingga masalah ini ketahuan saat build, bukan di server.

**CI.** Job `docker` di `.github/workflows/ci.yml` menjalankan shellcheck skrip infra,
`docker compose config`, build kedua image (tanpa push), memeriksa listener Caddy yang
memercayai header IP klien (tunnel & NPM), lalu smoke test stack produksi dengan rahasia acak
sekali pakai (termasuk `VALKEY_PASSWORD`), lalu memeriksa pada container yang berjalan bahwa postgres & valkey
benar-benar `read_only` + `cap_drop: ALL`, Valkey menolak tanpa password dan Postgres menjawab query. Uji kebijakan
konfigurasi (port, rahasia, header keamanan, dll.) ada di `apps/api/test/deploy-config.test.ts`.

**Action GitHub dikunci ke SHA commit** (keputusan #132): setiap `uses:` di `.github/workflows/*.yml` berbentuk
`owner/repo@<40 hex> # vX.Y.Z`. Dependabot (`github-actions`) tetap membuka PR pembaruan mingguan yang mengganti SHA
dan komentar versinya; tinjau PR itu seperti biasa. Menambah action baru: cari SHA tag-nya
(`gh api repos/<owner>/<repo>/git/ref/tags/<vX.Y.Z>`; bila tipenya `tag`, ikuti satu lapis lagi ke commit) dan tulis
dengan komentar versi; tes `deploy-config` menolak tag mengambang.

**Mencoba stack produksi di laptop** tanpa bentrok dengan stack development: buat env file
sementara (port Caddy lain, mis. `CADDY_HTTP_PORT=18080`, `OMVI_STORAGE_DIR` ke folder sementara)
lalu `OMVI_ENV_FILE=/path/env ./infra/prod.sh -p omvi-coba up -d --wait`. Bersihkan dengan
`... -p omvi-coba down -v`.
