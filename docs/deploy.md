# Deploy produksi OMVI ERP

Panduan memasang OMVI ERP di server sendiri (Ubuntu Server 26.04 LTS di NOC), langkah demi
langkah: menyiapkan server, menjalankan aplikasi, akses lewat Cloudflare Tunnel, upgrade,
backup & restore, rotasi kunci, dan pemecahan masalah.

> Semua contoh memakai nilai fiktif: domain `erp.example.com`, IP `192.0.2.x`. Ganti dengan milik
> Anda. **Jangan pernah** menyalin password, token, atau kunci ke repo ini (repo publik).

## Daftar isi

1. [Gambaran arsitektur](#1-gambaran-arsitektur)
2. [Kebutuhan](#2-kebutuhan)
3. [Menyiapkan server](#3-menyiapkan-server)
4. [Clone repo & mengisi konfigurasi](#4-clone-repo--mengisi-konfigurasi)
5. [Menjalankan pertama kali](#5-menjalankan-pertama-kali)
6. [Akses dari luar: Cloudflare Tunnel](#6-akses-dari-luar-cloudflare-tunnel)
7. [WhatsApp (WAHA) & worker](#7-whatsapp-waha--worker)
8. [Upgrade](#8-upgrade)
9. [Backup & restore](#9-backup--restore)
10. [Rotasi kunci & password](#10-rotasi-kunci--password)
11. [Pemecahan masalah](#11-pemecahan-masalah)
12. [Catatan untuk pengembang](#12-catatan-untuk-pengembang)

---

## 1. Gambaran arsitektur

```
Pengguna (HP/laptop)
      │ HTTPS
      ▼
Cloudflare ── Tunnel (koneksi KELUAR dari server, tanpa port masuk) ──┐
                                                                     ▼
┌─ server NOC (Docker Compose, project "omvi-prod") ─────────────────────────────┐
│  cloudflared ──► caddy :8880 ── web (file statis SPA)                          │
│                    └── /api/* ──► api :3100 ──► postgres (PostGIS+TimescaleDB)│
│                                     │      └──► valkey (antrean BullMQ)       │
│                                     └──► waha (WhatsApp)  [profile wa]        │
│  migrate (sekali jalan setiap start: migrasi database)                        │
│  worker (antrean WhatsApp, BullMQ) ──► postgres, valkey, waha                 │
└────────────────────────────────────────────────────────────────────────────────┘
   /srv/omvi/storage  file upload (foto)        /srv/omvi/backups  dump terakhir
   /opt/omvi          clone repo + .env.production
```

| File | Fungsi |
|---|---|
| `infra/docker-compose.prod.yml` | Definisi stack produksi |
| `infra/prod.sh` | Pembungkus `docker compose` (selalu pakai ini) |
| `infra/docker/Dockerfile` | Image `omvi/api` (API, migrasi, worker) & `omvi/web` (Caddy + web) |
| `infra/caddy/Caddyfile` | Web, reverse proxy `/api`, header keamanan |
| `.env.production.example` | Contoh konfigurasi; salinannya `.env.production` berisi rahasia |
| `infra/cloudflared/config.example.yml` | Contoh aturan Cloudflare Tunnel |
| `infra/server/setup.sh` | Persiapan server (firewall, Docker, dll.) |
| `infra/backup/` | Backup restic, uji restore, unit systemd |

Prinsip keamanan:

- **Tidak ada port database/antrean yang terbuka.** Postgres & Valkey ada di jaringan Docker
  internal tanpa akses internet. Hanya Caddy yang mempublikasikan port, dan default-nya hanya di
  `127.0.0.1` (cukup untuk Cloudflare Tunnel).
- Container aplikasi berjalan sebagai user non-root, filesystem read-only, tanpa capability Linux.
- Rahasia hanya ada di `.env.production` (mode 600) dan `/etc/omvi/` di server.

## 2. Kebutuhan

- Server dengan **Ubuntu Server 26.04 LTS** (instalasi minimal + OpenSSH). Saran awal: 4 core,
  8 GB RAM, SSD 100 GB+. Data NOC (time-series) adalah yang paling cepat bertambah.
- Akses SSH dengan **SSH key** (bukan password).
- Domain yang DNS-nya dikelola Cloudflare (untuk Cloudflare Tunnel), akun Cloudflare gratis cukup.
- Tempat backup off-site untuk restic: Google Drive/OneDrive (lewat rclone), S3/R2/B2, atau server
  lain lewat SFTP.
- Password manager untuk menyimpan kunci-kunci penting (lihat [bagian 4](#4-clone-repo--mengisi-konfigurasi)).

## 3. Menyiapkan server

Login ke server sebagai user admin (yang dibuat saat instalasi Ubuntu), lalu:

```bash
sudo apt update && sudo apt install -y git
git clone https://github.com/Xyio24/erp-omvi-wifi.git ~/omvi-setup

# Ganti dengan public key SSH laptop Anda (isi file ~/.ssh/id_ed25519.pub di laptop)
sudo DEPLOY_SSH_KEY="ssh-ed25519 AAAA...contoh admin@laptop" SWAP_SIZE=2G \
  bash ~/omvi-setup/infra/server/setup.sh
```

`setup.sh` aman dijalankan ulang kapan saja. Yang dikerjakan:

| Langkah | Detail |
|---|---|
| Waktu | Zona waktu `Asia/Jakarta`, sinkron jam dengan chrony |
| Update | `unattended-upgrades` untuk update keamanan Ubuntu. Docker **tidak** ikut diupgrade otomatis. Tidak reboot otomatis (set `AUTO_REBOOT=1` bila mau, jam 03:30) |
| Firewall | ufw: tolak semua koneksi masuk kecuali SSH (dibatasi laju). `OPEN_HTTP=1` membuka 80/443 |
| fail2ban | Blokir IP yang gagal login SSH 5x dalam 10 menit |
| Docker | Docker Engine + compose plugin dari repo resmi Docker; rotasi log & `live-restore` |
| User | User `omvi` (ganti dengan `DEPLOY_USER=`) anggota grup `docker` |
| Folder | `/opt/omvi` (aplikasi), `/srv/omvi/storage` (upload, milik uid 10001 = user di container), `/srv/omvi/backups`, `/etc/omvi` |
| Lainnya | Swap opsional (`SWAP_SIZE`), sysctl dasar, batas journal 1 GB |

Opsi tambahan: `SSH_PORT=2222` (bila sshd memakai port lain), `SSH_HARDEN=1` (matikan login SSH
dengan password & login root; **pastikan login dengan key sudah berhasil dulu**).

> Bila muncul "repo Docker belum menyediakan 'resolute'", Docker belum merilis paket untuk Ubuntu
> 26.04. Jalankan ulang dengan `DOCKER_APT_SUITE=noble` (paket Ubuntu 24.04).

> **Penting:** anggota grup `docker` setara root di server. Berikan hanya ke admin tepercaya.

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
| `BETTER_AUTH_SECRET` | kunci sesi login | `openssl rand -base64 32` |
| `OMVI_ENCRYPTION_KEY` | kunci enkripsi password perangkat/PPPoE | `openssl rand -base64 32` |
| `BETTER_AUTH_URL`, `WEB_ORIGIN` | URL publik ERP, mis. `https://erp.example.com` | |
| `VITE_MAP_CENTER` | titik tengah peta `lat,lng` area layanan | |
| `COMPANY_NAME`, `COMPANY_PHONE`, `COMPANY_BANK_INFO` | data perusahaan untuk seed awal | |

Variabel lain sudah punya default yang aman; penjelasannya ada di komentar file.

**Simpan di password manager** (bukan di server saja):

- `OMVI_ENCRYPTION_KEY`: tanpa kunci ini password perangkat & PPPoE di database (termasuk di
  backup) **tidak bisa dibaca lagi**.
- Seluruh isi `.env.production`, password restic (bagian 9), dan token Cloudflare Tunnel.

## 5. Menjalankan pertama kali

```bash
cd /opt/omvi
./infra/prod.sh build          # build image api & web (beberapa menit pertama kali)
./infra/prod.sh up -d --wait   # postgres, valkey -> migrasi -> api -> caddy
./infra/prod.sh ps             # semua harus "healthy"; migrate "Exited (0)"
curl -fsS http://127.0.0.1/api/health
```

Data awal (sekali saja) & akun owner pertama:

```bash
./infra/prod.sh exec api node dist/seed.mjs
./infra/prod.sh exec api node dist/create-admin.mjs --email pemilik@example.com --name "Nama Pemilik"
```

Password sementara ditampilkan sekali; segera login dan ganti. Seed **jangan** dijalankan di
setiap deploy (paket/template bawaan yang sudah dihapus akan muncul lagi).

Perintah harian:

```bash
./infra/prod.sh ps
./infra/prod.sh logs -f --tail 100 api
./infra/prod.sh restart api
./infra/prod.sh down            # mematikan semua (data tetap aman di volume)
```

Container otomatis menyala lagi setelah server reboot (`restart: unless-stopped`).

## 6. Akses dari luar: Cloudflare Tunnel

Cloudflare Tunnel membuat koneksi **keluar** dari server ke Cloudflare, jadi tidak perlu IP
publik, port forwarding, atau membuka port di firewall. HTTPS diurus Cloudflare.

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

Disarankan:

- Cloudflare → SSL/TLS: mode **Full**; aktifkan **Always Use HTTPS**.
- Lapisan login tambahan dengan **Cloudflare Access** (Zero Trust → Access → Applications), mis.
  hanya email karyawan yang boleh membuka halaman login.

Alternatif tanpa dashboard (aturan di file, *locally-managed*): lihat
`infra/cloudflared/config.example.yml`. Salinannya `infra/cloudflared/config.yml` di-gitignore.

### Akses dari LAN kantor (tanpa internet)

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

Karena `CADDY_BIND` kini IP LAN, cek kesehatan dari server memakai listener internal:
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

1. Isi `WAHA_API_KEY` (`openssl rand -hex 24`) dan `WAHA_DASHBOARD_PASSWORD`. Disarankan mengunci
   versi image: `WAHA_IMAGE=devlikeapro/waha:<versi>`.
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

## 8. Upgrade

```bash
cd /opt/omvi
sudo systemctl start omvi-backup     # backup dulu (lihat bagian 9); cek: journalctl -u omvi-backup
git pull
./infra/prod.sh build --pull         # --pull: sekalian ambil base image terbaru (patch keamanan)
./infra/prod.sh pull --ignore-buildable   # image pihak ketiga (postgres, valkey, waha, cloudflared)
./infra/prod.sh up -d --wait         # migrasi database berjalan otomatis sebelum api start
./infra/prod.sh ps
docker image prune -f                # hapus image lama yang tidak terpakai
```

- Migrasi database hanya maju. Untuk kembali ke versi lama setelah migrasi, restore backup
  (bagian 9) lalu `git checkout <versi lama>` + build.
- **Jangan** mengganti versi mayor PostgreSQL (`POSTGRES_IMAGE`, mis. pg18 → pg19) dengan cara
  ini: data lama tidak terbaca versi baru. Upgrade mayor = backup → stack baru → restore.
- Update keamanan Docker Engine: `sudo apt update && sudo apt upgrade` saat jam sepi (container
  tetap jalan berkat `live-restore`).

## 9. Backup & restore

Backup harian (systemd timer, 02:30 WIB) ke repo **restic** off-site:

- `pg_dump` database (format custom) + jumlah baris tiap tabel dari snapshot transaksi yang sama,
- folder upload `/srv/omvi/storage`,
- retensi: 7 harian, 4 mingguan, 12 bulanan (atur di `backup.env`),
- restic mengenkripsi, mengompresi, dan mendeduplikasi (hanya perubahan yang diunggah).

Uji restore mingguan (Minggu 04:00): snapshot terbaru direstore ke container Postgres sementara
tanpa jaringan, lalu jumlah baris tiap tabel dicocokkan dengan catatan saat backup. Database
produksi tidak disentuh.

### Memasang backup

```bash
# 1. Konfigurasi & password (di luar repo, hanya root)
sudo install -d -m 700 /etc/omvi
sudo install -m 600 /opt/omvi/infra/backup/backup.env.example /etc/omvi/backup.env
sudo sh -c 'umask 077; openssl rand -base64 32 > /etc/omvi/restic-password'
sudo cat /etc/omvi/restic-password     # SIMPAN di password manager sekarang

# 2. Remote, contoh Google Drive lewat rclone (ikuti wizard; beri nama remote "gdrive")
sudo rclone config --config /etc/omvi/rclone.conf
sudo chmod 600 /etc/omvi/rclone.conf

# 3. Isi RESTIC_REPOSITORY (mis. rclone:gdrive:omvi-backup) dan cek isian lain
sudo nano /etc/omvi/backup.env

# 4. Inisialisasi repo restic (sekali)
sudo bash -c 'set -a; . /etc/omvi/backup.env; set +a; restic init'

# 5. Coba manual, lalu pasang timer
sudo /opt/omvi/infra/backup/backup.sh
sudo /opt/omvi/infra/backup/restore-test.sh
sudo cp /opt/omvi/infra/backup/systemd/omvi-*.service /opt/omvi/infra/backup/systemd/omvi-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now omvi-backup.timer omvi-restore-test.timer
systemctl list-timers 'omvi-*'
```

Unit systemd mengasumsikan repo di `/opt/omvi`; sesuaikan `ExecStart` bila berbeda.

Pantau hasilnya: `journalctl -u omvi-backup -n 50` dan `journalctl -u omvi-restore-test -n 80`.
Agar kegagalan langsung ketahuan, isi `BACKUP_PING_URL` / `RESTORE_TEST_PING_URL` dengan URL
monitor (mis. healthchecks.io); skrip mengirim ping start/sukses/gagal.

Perintah restic yang berguna (sebagai root, setelah memuat konfigurasi):

```bash
sudo -i
set -a; . /etc/omvi/backup.env; set +a
restic snapshots --tag omvi            # daftar backup
restic stats latest                    # ukuran
restic unlock                          # bila ada lock basi setelah backup terputus
```

> Disarankan juga menyimpan salinan kedua di lokasi lain (mis. disk USB yang dibawa pulang)
> dengan repo restic kedua, dijalankan manual berkala.

### Restore darurat (server rusak / pindah server)

Yang dibutuhkan: password restic, kredensial remote (rclone/S3), dan isi `.env.production` lama
(**terutama `OMVI_ENCRYPTION_KEY` yang sama**) dari password manager.

```bash
# 1. Server baru: bagian 3 & 4 (setup.sh, clone, .env.production berisi nilai LAMA), lalu
#    pasang /etc/omvi/backup.env, restic-password, rclone.conf seperti di atas.

# 2. Ambil backup terbaru (sebagai root)
sudo -i
set -a; . /etc/omvi/backup.env; set +a
restic snapshots --tag omvi
restic restore latest --tag omvi --target /root/restore
ls /root/restore/srv/omvi/backups/db/        # omvi.dump, row-counts.tsv, backup-info.txt
exit

# 3. Postgres saja, database masih kosong
cd /opt/omvi
./infra/prod.sh build
./infra/prod.sh up -d --wait postgres

# 4. Restore (TimescaleDB wajib diapit pre_restore / post_restore)
./infra/prod.sh exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS timescaledb" -c "SELECT timescaledb_pre_restore()"'
sudo cat /root/restore/srv/omvi/backups/db/omvi.dump | ./infra/prod.sh exec -T postgres sh -c 'cat > /tmp/omvi.dump'
./infra/prod.sh exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error /tmp/omvi.dump && rm /tmp/omvi.dump'
./infra/prod.sh exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT timescaledb_post_restore()"'

# 5. File upload
sudo rsync -a /root/restore/srv/omvi/storage/ /srv/omvi/storage/
sudo chown -R 10001:10001 /srv/omvi/storage

# 6. Jalankan semuanya, cek, lalu hapus /root/restore
./infra/prod.sh up -d --wait
sudo rm -rf /root/restore
```

Restore ke server yang **sama** (mis. data terhapus tidak sengaja): hentikan aplikasi dulu
(`./infra/prod.sh stop api worker caddy`), kosongkan database, lalu langkah 4-6:

```bash
./infra/prod.sh exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
```

> `pg_dump` mencetak peringatan *circular foreign-key constraints ... continuous_agg*: itu normal
> untuk TimescaleDB dan ditangani oleh `timescaledb_pre_restore()`.

## 10. Rotasi kunci & password

Lakukan backup dulu (`sudo systemctl start omvi-backup`) sebelum rotasi apa pun. Setelah
mengubah `.env.production`, `./infra/prod.sh up -d` membuat ulang container yang terdampak.

| Rahasia | Langkah | Dampak |
|---|---|---|
| `BETTER_AUTH_SECRET` | ganti nilai, `./infra/prod.sh up -d` | semua pengguna harus login ulang |
| `POSTGRES_PASSWORD` | lihat di bawah | jeda singkat |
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

./infra/prod.sh stop api worker
./infra/prod.sh run --rm --no-deps -e OMVI_ENCRYPTION_KEY_NEW api node dist/rotate-encryption-key.mjs          # simulasi
./infra/prod.sh run --rm --no-deps -e OMVI_ENCRYPTION_KEY_NEW api node dist/rotate-encryption-key.mjs --apply  # terapkan

nano .env.production             # OMVI_ENCRYPTION_KEY = kunci baru
./infra/prod.sh up -d --wait
unset OMVI_ENCRYPTION_KEY_NEW
```

**Simpan kunci lama** selama masih ada backup yang dibuat sebelum rotasi (default 12 bulan):
backup lama hanya bisa dibaca dengan kunci lama.

## 11. Pemecahan masalah

Mulai selalu dari: `./infra/prod.sh ps` lalu `./infra/prod.sh logs --tail 200 <service>`.

| Gejala | Penyebab & solusi |
|---|---|
| `Env file tidak ditemukan` | Belum ada `.env.production` di root repo (bagian 4) |
| `required variable POSTGRES_PASSWORD is missing` | Isi `POSTGRES_PASSWORD` di `.env.production` |
| `bind source path does not exist: /srv/omvi/storage` | Jalankan `setup.sh`, atau `sudo install -d -m 750 -o 10001 -g 10001 /srv/omvi/storage` |
| api tidak start, `migrate` *Exited (1)* | `./infra/prod.sh logs migrate`: migrasi gagal; perbaiki penyebabnya lalu `up -d` lagi |
| api *unhealthy*, log `Konfigurasi .env tidak valid` | Variabel wajib kosong/salah format (mis. kunci bukan 32 byte base64) |
| Gagal menyimpan foto: `EACCES` | `sudo chown -R 10001:10001 /srv/omvi/storage` |
| Browser: 502 Bad Gateway | api mati / restart: `./infra/prod.sh logs api` |
| Login gagal / `Invalid origin` / CORS | `BETTER_AUTH_URL` & `WEB_ORIGIN` harus sama persis dengan URL di browser (https, tanpa `/` di akhir) |
| Login berhasil tapi langsung kembali ke halaman login | Dibuka lewat `http://`: cookie sesi `Secure` ditolak browser. Pakai HTTPS (bagian 6, *Akses dari LAN kantor*) |
| Upload gagal `413` | Perbesar `CADDY_MAX_BODY`, lalu `./infra/prod.sh up -d caddy` |
| Peta kosong, konsol browser: *Content Security Policy* | Isi `CSP_MAP_SOURCES` dengan origin tile/style, `up -d caddy` |
| Situs tidak terbuka lewat domain | `./infra/prod.sh logs cloudflared`; cek token & Public Hostname mengarah ke `caddy:8880` |
| Login sering `Too many requests` untuk semua pengguna | Public Hostname tunnel harus ke `caddy:8880`, bukan `caddy:80` (di port 80 header IP klien tidak dipercaya) |
| Antrean error `OOM command not allowed` | Valkey penuh: naikkan `VALKEY_MAXMEMORY` & `VALKEY_MEM_LIMIT`, cek job yang menumpuk |
| Postgres `could not resize shared memory segment` | Naikkan `shm_size` postgres di compose |
| Container sering restart (OOM) | `docker stats`; naikkan `*_MEM_LIMIT` di `.env.production` |
| Disk penuh | `docker system df`, `docker image prune -f`, `journalctl --vacuum-size=500M` |
| Jam/tanggal salah | `timedatectl`; `chronyc tracking` |
| Backup gagal | `journalctl -u omvi-backup -n 100`; repo terkunci → `restic unlock`; remote → `rclone lsd gdrive: --config /etc/omvi/rclone.conf` |
| Uji restore: tabel `BEDA` / `HILANG` | Backup tidak utuh: jalankan backup manual, ulangi uji; bila tetap, periksa log `pg_dump` |
| SSH terblokir fail2ban | Dari konsol server: `sudo fail2ban-client set sshd unbanip <IP>` |

Masuk ke database untuk pemeriksaan: `./infra/prod.sh exec postgres psql -U omvi -d omvi`.

## 12. Catatan untuk pengembang

**Build produksi app server.** `tools/bundle.mjs` (esbuild) membundel entry TypeScript menjadi
file `.mjs` mandiri: import tanpa ekstensi, paket workspace `@omvi/*`, dan semua dependensi npm
ikut masuk, sehingga image runtime tidak membawa `node_modules` maupun dev dependency.

```bash
corepack pnpm --filter @omvi/api build    # -> apps/api/dist/{index,migrate,seed,create-admin,healthcheck,rotate-encryption-key}.mjs
corepack pnpm --filter @omvi/api start    # node dist/index.mjs
```

**Menambah app server baru** (mis. poller NOC; `apps/worker` sudah memakai pola ini):

1. Di `apps/<nama>/package.json`:
   ```json
   "build": "node ../../tools/bundle.mjs src/index.ts",
   "start": "node --enable-source-maps dist/index.mjs"
   ```
2. Tidak perlu mengubah Dockerfile: semua `apps/*/dist` (selain web) otomatis disalin ke image
   `omvi/api` di `/app/apps/<nama>/dist`.
3. Di `infra/docker-compose.prod.yml`, salin service `worker` dan ganti `command`, mis.
   `["node", "/app/apps/poller/dist/index.mjs"]`.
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
`docker compose config`, build kedua image (tanpa push), lalu smoke test stack produksi dengan
rahasia acak sekali pakai. Uji kebijakan konfigurasi (port, rahasia, header keamanan, dll.) ada
di `apps/api/test/deploy-config.test.ts`.

**Mencoba stack produksi di laptop** tanpa bentrok dengan stack development: buat env file
sementara (port Caddy lain, mis. `CADDY_HTTP_PORT=18080`, `OMVI_STORAGE_DIR` ke folder sementara)
lalu `OMVI_ENV_FILE=/path/env ./infra/prod.sh -p omvi-coba up -d --wait`. Bersihkan dengan
`... -p omvi-coba down -v`.
