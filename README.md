# OMVI ERP: ERP untuk ISP FTTH

[![CI](https://github.com/Xyio24/erp-omvi-wifi/actions/workflows/ci.yml/badge.svg)](https://github.com/Xyio24/erp-omvi-wifi/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)
![PostgreSQL 18](https://img.shields.io/badge/PostgreSQL-18%20%2B%20PostGIS%20%2B%20TimescaleDB-4169E1?logo=postgresql&logoColor=white)

ERP berbasis web untuk ISP FTTH skala kecil–menengah: data pelanggan, topologi jaringan & peta,
work order teknisi, billing & isolir, keuangan, inventaris, sampai NOC (MikroTik, OLT ZTE, ONT).
Dibuat untuk menggantikan pengelolaan berbasis spreadsheet + Apps Script yang mulai rapuh
ketika pelanggan bertambah.

> Status: **dalam pengembangan aktif** (semua gelombang pengembangan selesai; tersisa deploy, parallel run, UAT & cutover oleh owner: lihat docs/deploy.md, docs/parallel-run.md, docs/uat, docs/cutover.md). Lihat [Roadmap](#roadmap).

## Fitur

**Sudah tersedia**
- **Topologi FTTH terstruktur**: OLT → PON port (1 port = 1 area) → splitter 1:2 → RK 1 & RK 2 (1:8)
  → ODP (1:8, bisa ODP terusan) → pelanggan. Kode RK/ODP dibuat otomatis, maksimal 128 pelanggan per PON.
- **Peta jaringan** (MapLibre + OpenStreetMap): area, OLT, RK, ODP (warna = sisa port), rumah pelanggan,
  garis RK → ODP → rumah, dan pencarian **ODP terdekat yang masih punya port kosong** (PostGIS).
- **Input koordinat toleran format lapangan**: desimal dengan pemisah campur, urutan terbalik,
  Plus Code Google Maps, atau GPS dari HP.
- **ID pelanggan pluggable**: skema lama (angka kode ODP + port) tetap dipakai, dengan deteksi bentrok.
  Format baru bisa ditambah tanpa mengubah ID lama.
- **Pelanggan & profil 360°**: daftar dengan filter, tambah pelanggan dengan memilih port ODP (ID
  diterbitkan otomatis), profil berisi layanan & paket, tagihan, perangkat, riwayat status/isolir,
  dan lokasi di peta. Password PPPoE disimpan terenkripsi.
- **Lead & Sales**: papan kanban & tabel per status, form cepat sales di HP dengan GPS, dan
  **cek coverage otomatis** (ODP aktif berport kosong dalam radius yang diatur di Pengaturan).
  Sales hanya melihat lead miliknya.
- **Foto & lampiran**: unggah foto dari HP (diperkecil otomatis), galeri di profil pelanggan, lead,
  RK & ODP. File disimpan di disk server dengan akses per peran (foto KTP hanya untuk admin).
- **Pesan WhatsApp**: log semua pesan, tulis dari template lalu Salin / Buka WhatsApp (wa.me) atau
  antrekan ke WAHA, grup tujuan (teknisi, NOC). Kirim otomatis lewat worker dengan batas harian &
  jeda acak, **mati secara bawaan**.
- **Template Pesan WhatsApp** di menu tersendiri: variabel `{{nama}}`, `{{jatuh_tempo}}`, dsb.,
  pratinjau, mode manual (salin / wa.me) atau otomatis (WAHA).
- **Pegawai & hak akses (RBAC)**: owner, super admin, admin/CS, kasir, NOC, teknisi, sales.
  Menu yang tidak boleh diakses disembunyikan.
- **Pengaturan bisnis** dari UI: siklus tagihan, isolir, reminder, ambang redaman, VLAN, cek coverage, WhatsApp.
- **Audit log** untuk setiap perubahan data penting.
- **Migrasi dari spreadsheet**: topologi, pelanggan, layanan & ONU, dengan dry-run dan laporan per sel.
- **Work order**: RK, ODP, pasang baru (PSB) dan gangguan dengan riwayat lengkap (tidak pernah dihapus);
  lead yang dijadwalkan dikonversi menjadi WO PSB.
- **Kasir & billing**: pembayaran, nominal & jatuh tempo otomatis, kuitansi, tunda isolir per pelanggan,
  mode isolir manual/otomatis di Pengaturan.
- **Integrasi MikroTik**: secret PPPoE (password unik buatan sistem, terenkripsi), isolir & buka isolir
  lewat antrean worker, rekonsiliasi secret. **Dry-run secara bawaan**; mode live per router hanya
  dinyalakan owner dan setiap tulis diverifikasi (hanya jalur PPP secret/active).
- **Keuangan**: buku kas per akun, setoran kasir, fee PSB/AE, cashback, kasbon.
- **Inventaris & aset ONT**: master barang, stok masuk/keluar, kode aset PREFIX-NNN, QC, RAB,
  pembelian dan peringatan stok menipis.
- **Poller NOC**: status ONU, redaman PON (SNMP ZTE) dan pengumpulan traffic pelanggan;
  nonaktif bawaan, OID menunggu verifikasi NOC.
- **Editor peta**: pilih koordinat langsung di peta pada form RK/ODP, gambar & edit jalur kabel.
- **Driver OLT ZTE C320/C300** (provisioning ONU, parser CLI, peta OID SNMP): default dry-run,
  dites ke simulator.
- **PWA teknisi**: kirim hasil WO dari HP (foto, GPS, redaman, material, SN ONT) dengan draf dan antrean
  kirim offline; data lokal terikat ke akun pemilik.
- **Kualitas & kesiapan go-live**: uji E2E Playwright di CI ([docs/e2e.md](docs/e2e.md)), review keamanan dengan
  matriks hak akses ([docs/keamanan.md](docs/keamanan.md)), halaman **Kesiapan Go-Live**, skenario UAT per peran
  ([docs/uat](docs/uat/README.md)), runbook cutover ([docs/cutover.md](docs/cutover.md)), panduan per peran + menu
  **Bantuan** ([docs/panduan](docs/panduan/README.md)), uji beban ([docs/performa.md](docs/performa.md)), latihan
  restore ([docs/backup-restore.md](docs/backup-restore.md)) dan `./infra/prod.sh preflight` untuk pemeriksaan server.
- **Validasi super admin**: checklist kelengkapan, lalu aktivasi otomatis (pelanggan aktif, pembayaran
  pertama, secret PPPoE, fee, pesan AKTIVASI) dan potong stok dari WO.
- **Job harian isolir & reminder H-n**: mode isolir tetap manual; job menghitung kandidat dan membuat
  pesan reminder (held selama kirim otomatis mati).
- **Halaman isolir pelanggan** (listener khusus) dan **Cek tagihan** publik dengan batas laju.
- **Helpdesk**: tiket dengan SLA, komentar, lampiran, dan pembuatan WO gangguan.
- **Provisioning & remote ONU**: pratinjau lalu eksekusi, reboot, ganti WiFi, rotasi password PPPoE
  (ONU lalu router). Dry-run bawaan; live per OLT hanya oleh owner.
- **Dashboard bisnis & NOC** dengan grafik, termasuk grafik traffic live.
- **Migrasi lead & WO terbuka** (`migrate:sheets leads` / `work-orders`, dry-run; apply menunggu izin).
- **Siap deploy on-prem**: image Docker, compose produksi, Nginx Proxy Manager, hardening server,
  backup harian ke NAS + uji restore, notifikasi reboot ke NOC ([panduan](docs/deploy.md)).

- **Alarm NOC**: debounce dan korelasi root cause (ONU → ODP → RK → PON → OLT), tiket otomatis, notifikasi
  grup NOC (held selama kirim otomatis mati); aktif bila poller NOC aktif ([panduan](docs/alarm-noc.md)).
- **Inbox WhatsApp**: pesan masuk WAHA, balas lewat outbox, tautkan pelanggan, buat tiket; balasan otomatis
  kata kunci mati bawaan ([panduan](docs/kotak-masuk-wa.md)).
- **Portal pelanggan** (mati bawaan): login OTP atau tautan dari staf, riwayat & kuitansi, lapor gangguan,
  ganti WiFi, Bayar online ([panduan](docs/portal-pelanggan.md)).
- **Payment gateway QRIS/VA**: simulator, Midtrans, Xendit; webhook bertanda tangan & idempoten, tinjauan,
  rekonsiliasi harian. Provider "Tidak dipakai" bawaan; live menunggu akun & kunci owner ([panduan](docs/payment-gateway.md)).
- **Voucher hotspot MikroTik**: batch, cetak A4 dengan QR, penjualan idempoten + kas; sinkron router dry-run ([panduan](docs/hotspot-voucher.md)).
- **GenieACS (TR-069)** opsional untuk ONT multi-merk: mati bawaan (profil compose `acs`), tulis dry-run ([panduan](docs/genieacs.md)).
- **Laporan lanjutan**: pendapatan, piutang, churn, kinerja teknisi, keuangan, stok, ekspor CSV/XLSX beraudit.
- **Alat parallel run**: `corepack pnpm migrate:sheets compare` membandingkan ERP dengan spreadsheet ([panduan](docs/parallel-run.md));
  kunci sesi OLT lintas proses dan penyapu aksi OLT macet.
- **Uji beban & operasi produksi**: pembangkit data sintetis 2.000/10.000 pelanggan dan pengukur latensi
  (`scripts/load-test`, hanya database `*_load`; hasil di [docs/performa.md](docs/performa.md)), latihan restore bulanan
  ([docs/backup-restore.md](docs/backup-restore.md)), `./infra/prod.sh preflight` (pemeriksaan kesiapan produksi),
  status antrean latar di menu Status Server, dan ID permintaan di log API.
- **Panduan pengguna & menu Bantuan**: panduan Indonesia per peran (owner, super admin, admin/CS, kasir, teknisi, NOC, sales) plus mulai cepat, istilah, dan FAQ
  di [docs/panduan](docs/panduan/README.md); tampil di menu **Bantuan** (disaring menurut peran, bisa dicari) dengan tautan "?" dari halaman Kasir, Validasi, Penagihan, dan Provisioning.
- **Uji E2E Playwright**: 12 alur utama plus pemeriksaan CSP produksi di Chromium, database terpisah, tanpa panggilan ke WhatsApp/MikroTik/OLT ([panduan](docs/e2e.md)).

- **Review keamanan & kesiapan go-live**: hardening (CSRF, pembatas login, kebijakan password, SSRF, log tanpa data
  pribadi; [docs/keamanan.md](docs/keamanan.md)), halaman **Kesiapan Go-Live**, daftar UAT per peran, dan runbook cutover
  ([docs/cutover.md](docs/cutover.md)).

- **Keputusan owner gelombang 6**: satu password PPPoE bersama untuk semua pelanggan (rotasi dinonaktifkan), WhatsApp
  otomatis sejak H0 (balasan kata kunci tetap mati), template REMINDER_H0, isolir otomatis pada jadwal 00:10, koreksi
  jatuh tempo layanan, alamat & logo di kuitansi, halaman kelola paket, batas persetujuan RAB admin, NOC melihat MRR &
  tunggakan, menu sensitif disembunyikan untuk kasir/sales/teknisi, password staf min. 8 karakter, dialog konfirmasi
  seragam (tanpa kotak bawaan browser), pin sidik jari TLS poller, batas grafik live & batas tulis router di Pengaturan,
  pemindai SN di Safari iOS, serta pengerasan Postgres/Valkey/WAHA (password Valkey, WAHA dikunci versi + digest).
  Keputusan lengkap ada di [ROADMAP.md](ROADMAP.md#sudah-diputuskan).

## Stack

| Bagian | Teknologi |
|---|---|
| Web | React 19, Vite 8, TanStack Router & Query, Tailwind CSS v4, MapLibre GL |
| API | Node.js 24, Hono 4, Zod 4, better-auth (sesi cookie), RBAC + audit log |
| Database | PostgreSQL 18 + PostGIS 3.7 + TimescaleDB 2.32, Drizzle ORM |
| Antrean | Valkey (BullMQ) |
| WhatsApp | [WAHA](https://waha.devlike.pro/) self-hosted |
| Deploy | Docker Compose di Ubuntu Server, Cloudflare + Nginx Proxy Manager, backup ke NAS ([panduan](docs/deploy.md)) |

## Struktur repo

```
apps/api          REST API (Hono)                    → src/routes/*
apps/web          Antarmuka web (React)              → src/routes/*
apps/worker       Worker latar (BullMQ di Valkey)    → antrean WhatsApp via WAHA, isolir/PPPoE MikroTik
packages/core     Aturan bisnis murni + unit test: kode topologi, ID pelanggan, jatuh tempo,
                  isolir, parser koordinat/Plus Code, template pesan, uang, tanggal
packages/db       Skema Drizzle, migrasi SQL (PostGIS/Timescale), seed
packages/mikrotik Driver MikroTik RouterOS API (TLS + pin sidik jari, PPPoE, isolir, traffic;
                  default dry-run) + simulator RouterOS untuk tes
packages/waha     Klien WAHA (kirim teks, status sesi, daftar grup, verifikasi webhook)
packages/zte      Driver OLT ZTE C320/C300: template provisioning ONU, sesi CLI telnet/SSH
                  (default dry-run), parser output, peta OID SNMP, simulator OLT untuk tes
infra/            docker-compose.yml (development: PostgreSQL, Valkey, WAHA)
                  docker-compose.prod.yml + prod.sh, Dockerfile, Caddy, Cloudflare Tunnel,
                  setup server, backup restic -> panduan: docs/deploy.md
tools/bundle.mjs  Bundler produksi app server (esbuild)
.github/          CI (typecheck, tes, build, gitleaks) & Dependabot
```

## Menjalankan (development)

Prasyarat: **Node.js 24** dan **Docker**. pnpm dipanggil lewat `corepack pnpm`
(atau jalankan `corepack enable` sekali dengan hak admin agar cukup mengetik `pnpm`).

```bash
corepack pnpm install
cp .env.example .env            # isi password & kunci (cara membuatnya ada di komentar file)
corepack pnpm infra:up          # PostgreSQL + Valkey
corepack pnpm db:migrate
corepack pnpm db:seed           # paket, model ONT, template pesan, pengaturan awal
corepack pnpm --filter @omvi/api create-admin --email <email> --name "<nama>"
corepack pnpm dev               # API :3100 + web http://localhost:5173 + worker
```

Bila port 5432 atau 3100 sudah dipakai aplikasi lain, ubah `POSTGRES_PORT`/`DATABASE_URL`
atau `API_PORT`/`BETTER_AUTH_URL` di `.env`.

### WhatsApp (WAHA)

Pesan dicatat di menu **Pesan WhatsApp**. Mode manual (Salin / Buka WhatsApp lewat wa.me) tidak
butuh WAHA. Kirim otomatis dikerjakan `apps/worker` dengan jeda acak & batas harian, dan
**mati secara bawaan**; selama mati, pesan otomatis berstatus *Ditahan*.

1. Isi `WAHA_API_KEY`, `WAHA_DASHBOARD_PASSWORD` dan `WAHA_WEBHOOK_HMAC_KEY` (`openssl rand -hex 32`) di `.env`.
2. `corepack pnpm infra:up:wa`, lalu scan QR di `http://127.0.0.1:3001/dashboard` dengan nomor WhatsApp kantor.
3. Cek kartu **Status WhatsApp** di Pengaturan, isi chat ID grup teknisi/NOC di Pengaturan › WhatsApp (atau *Pesan WhatsApp › Grup tujuan*, isinya sama).
4. Aktifkan *Pengaturan › WhatsApp › Kirim otomatis*.

Webhook WAHA (status terkirim/dibaca) hanya diterima bila tanda tangan HMAC SHA-512-nya cocok.

### Migrasi dari spreadsheet

Download keempat spreadsheet lama sebagai `.xlsx` ke `data/sheets/` (folder ini di-ignore git
karena berisi data pribadi). Nama file bebas; workbook dikenali dari nama tab-nya.

```bash
corepack pnpm migrate:sheets topology            # dry-run: periksa data + simulasi, tidak menyimpan
corepack pnpm migrate:sheets topology --apply    # simpan area, RK, ODP, redaman & link foto
corepack pnpm migrate:sheets customers           # dry-run pelanggan, layanan & ONU (setelah topologi)
corepack pnpm migrate:sheets customers --apply   # simpan pelanggan, layanan, ONU, redaman & link foto
corepack pnpm migrate:sheets leads               # dry-run lead dari form F. Pem Baru (setelah customers, untuk menautkan pelanggan)
corepack pnpm migrate:sheets leads --apply       # simpan lead + foto rumah/KTP
corepack pnpm migrate:sheets work-orders         # dry-run WO RK/ODP yang masih terbuka (setelah topology)
corepack pnpm migrate:sheets work-orders --apply # simpan WO bangun RK/ODP
corepack pnpm migrate:sheets payments            # dry-run LOG Payment (setelah customers; --apply menunggu persetujuan)
corepack pnpm migrate:sheets cash                # dry-run buku kas CASH & TRANSFER (setelah payments)
corepack pnpm migrate:sheets stock               # dry-run model ONT, barang, saldo awal, RAB (--apply menunggu persetujuan)
```

Urutan lengkap, status tiap langkah, dan aturan lead, WO terbuka serta verifikasi total kas ada di [docs/migrasi.md](docs/migrasi.md).

Langkah yang sama bisa dijalankan dari browser lewat menu **Sistem > Impor Data** (owner dan super admin): berkas diunggah ke memori server, tiap
penyimpanan didahului simulasi, dan penyimpanan dijaga kunci, frasa, dan catatan cadangan. Prosedurnya ada di [docs/migrasi.md](docs/migrasi.md#prosedur-di-halaman)
dan, untuk hari cutover, [docs/cutover.md](docs/cutover.md) bagian 7.1.

Laporan lengkap (masalah data per sel, mis. redaman salah ketik atau koordinat yang tidak terbaca)
ditulis ke `data/reports/`. Migrasi aman diulang: data yang sudah ada dilewati, kecuali dengan `--update`.
Opsi lain: `--dir <folder>` (lokasi export, default `data/sheets`), `--olt "<nama>"` (khusus topology).

Migrasi pelanggan memakai ID pelanggan lama apa adanya (juga sebagai username PPPoE) dan menghitung
ulang status dengan rumus sheet lama per hari ini (WIB): Expired `-`/kosong = FASUM, Expired sudah
lewat = isolir. ODP & port harus sudah ada dari migrasi topologi; bentrok dengan isi database membatalkan
seluruh penulisan. Password PPPoE lama ikut disimpan (terenkripsi) hanya bila `LEGACY_PPPOE_PASSWORD`
diisi di `.env`.

### Perintah lain

| Perintah | Fungsi |
|---|---|
| `corepack pnpm test` | Semua tes. Tes API memakai database terpisah `<db>_test` yang dibuat otomatis |
| `corepack pnpm typecheck` | Pemeriksaan tipe seluruh workspace |
| `corepack pnpm e2e` | Uji E2E Playwright (browser sungguhan, database `<db>_e2e` terpisah, port 3211/5211). Lihat [docs/e2e.md](docs/e2e.md) |
| `corepack pnpm db:generate` | Buat migrasi dari perubahan skema di `packages/db/src/schema` |
| `corepack pnpm db:studio` | Drizzle Studio (lihat isi database) |
| `corepack pnpm --filter @omvi/worker dev` | Jalankan worker saja (antrean WhatsApp); `corepack pnpm dev` sudah termasuk worker |
| `corepack pnpm infra:up:wa` | PostgreSQL + Valkey + WAHA (hanya bila WhatsApp otomatis mau dicoba) |
| `corepack pnpm --filter @omvi/api rotate-encryption-key` | Enkripsi ulang semua kredensial dengan kunci baru (`OMVI_ENCRYPTION_KEY_NEW`); tanpa `--apply` hanya simulasi. Langkah lengkap di [docs/deploy.md](docs/deploy.md) |
| `corepack pnpm --filter @omvi/load-test generate --customers 2000 --database-url <.../nama_load>` | Bangkitkan data sintetis uji beban (menolak database `omvi` dan `omvi_test`); ukur dengan `bench`. Lihat [docs/performa.md](docs/performa.md) |
| `./infra/prod.sh preflight` | Pemeriksaan kesiapan produksi yang tidak destruktif (env, disk, waktu, Docker, port, backup); lihat [docs/deploy.md](docs/deploy.md) |
| `corepack pnpm infra:down` | Matikan container |

### Aturan menulis tes yang stabil

Tes terintegrasi memakai database uji bersama (satu per paket: `<db>_test`, `<db>_worker_test`, `<db>_poller_test`,
`<db>_migrate_test`) dan Valkey bersama. Supaya hasilnya sama di mesin sibuk, urutan berkas apa pun, dan jam berapa pun:

- **Pengaturan**: tabel `settings` dipulihkan otomatis setelah tiap berkas tes (`test/isolate-settings.ts`). Tetap
  kembalikan data lain yang Anda ubah, dan pakai kode/SN/nomor HP unik per berkas (`${Date.now() % 1_000_000}${++n}`).
- **Waktu**: jangan memakai `Date.now()` di dekat batas jam/hari/bulan. Pakai jam tetap (`now` yang diinjeksi, tanggal
  tetap) atau ratakan ke batas bucket. `todayLocal()` di awal berkas aman karena global setup menunda mulai tes bila
  kurang dari 10 menit menjelang tengah malam WIB (`OMVI_TEST_CLOCK_GUARD=off` untuk mematikan).
- **Menunggu**: jangan `setTimeout` lalu berharap; tunggu kondisinya (`waitFor`) dan beri batas waktu longgar. Kurangi
  pekerjaan yang bisa dihemat (mis. satu pemanggilan `bash` per tes) daripada menaikkan timeout.
- **Valkey & port**: nama antrean/prefix unik (`randomUUID()` atau `testKeyPrefix()`), port `0` (acak), semua di `127.0.0.1`.
- **Pola yang bisa cocok kebetulan**: jangan memeriksa respons dengan regex berupa potongan angka pendek (mis. `/3171/`);
  UUID, kode, dan stempel waktu bisa memuatnya. Periksa nilai utuh atau nama kunci.
- Periksa kebocoran antar berkas dengan `corepack pnpm --filter @omvi/api exec vitest run --sequence.shuffle.files`.

Produksi (server Ubuntu) memakai `infra/prod.sh` sebagai pembungkus `docker compose`; lihat [docs/deploy.md](docs/deploy.md).

## Konfigurasi

Semua konfigurasi lewat `.env` (lihat [`.env.example`](.env.example)). Yang penting:

| Variabel | Keterangan |
|---|---|
| `DATABASE_URL` | Koneksi PostgreSQL. Wajib, tidak ada nilai bawaan di kode |
| `BETTER_AUTH_SECRET` | Secret sesi login (`openssl rand -base64 32`) |
| `OMVI_ENCRYPTION_KEY` | Kunci AES-256-GCM untuk kredensial perangkat. **Cadangkan**: tanpa kunci ini data terenkripsi tidak bisa dibaca |
| `REDIS_URL` | Koneksi Valkey untuk antrean worker |
| `STORAGE_DIR` | Folder file upload (foto, KTP, bukti transfer). Kosong = `<repo>/storage`; di produksi arahkan ke folder yang ikut di-backup |
| `MAX_UPLOAD_MB` | Batas ukuran satu file upload (default 10 MB) |
| `WAHA_API_KEY`, `WAHA_WEBHOOK_HMAC_KEY` | Kunci API & HMAC webhook WAHA (lihat bagian WhatsApp) |
| `LEGACY_PPPOE_PASSWORD` | Opsional, password PPPoE lama untuk migrasi pelanggan (disimpan terenkripsi). Jangan di-commit |
| `COMPANY_BANK_INFO` | Isi `{{info_rekening}}` di template pesan |
| `VITE_MAP_CENTER` | Pusat peta & referensi Plus Code pendek, format `lat,lng` |
| `VITE_MAP_STYLE_URL` | Opsional, style basemap MapLibre (default OpenStreetMap) |

## Kustomisasi cepat

- **Warna/tema**: token `@theme` di `apps/web/src/styles.css`.
- **Teks WhatsApp**: menu *Template Pesan* di aplikasi, tanpa mengubah kode.
- **Aturan bisnis** (siklus tagihan, isolir, reminder, ambang redaman, VLAN): menu *Pengaturan*.
- **Format ID pelanggan baru**: tambah strategi di `packages/core/src/customer-id/`, lalu pilih di Pengaturan.

## Dokumentasi

Semua dokumen berbahasa Indonesia dan memakai contoh fiktif.

**Pengguna (per peran)**: [indeks panduan](docs/panduan/README.md) ·
[mulai cepat](docs/panduan/mulai-cepat.md) ·
[owner](docs/panduan/owner.md) ·
[super admin](docs/panduan/super-admin.md) ·
[admin/CS](docs/panduan/admin-cs.md) ·
[kasir](docs/panduan/kasir.md) ·
[teknisi](docs/panduan/teknisi.md) ·
[NOC](docs/panduan/noc.md) ·
[sales](docs/panduan/sales.md) ·
[istilah](docs/panduan/istilah.md) ·
[FAQ](docs/panduan/faq.md). Isi yang sama tampil di menu **Bantuan** aplikasi.

**Go-live & UAT**: [UAT (indeks)](docs/uat/README.md) ·
[owner](docs/uat/01-owner.md) ·
[super admin](docs/uat/02-super-admin.md) ·
[admin/CS](docs/uat/03-admin-cs.md) ·
[kasir](docs/uat/04-kasir.md) ·
[teknisi](docs/uat/05-teknisi.md) ·
[NOC](docs/uat/06-noc.md) ·
[sales](docs/uat/07-sales.md) ·
[runbook cutover](docs/cutover.md) ·
[checklist cutover (1 halaman)](docs/cutover-checklist.md) ·
[parallel run](docs/parallel-run.md) ·
[migrasi spreadsheet](docs/migrasi.md)

**Operasional & server**: [deploy produksi (termasuk preflight)](docs/deploy.md) ·
[backup, restore & latihan bulanan](docs/backup-restore.md) ·
[performa 2.000/10.000 pelanggan](docs/performa.md) ·
[keamanan](docs/keamanan.md) ·
[integrasi MikroTik](docs/mikrotik.md) ·
[verifikasi SNMP OLT](docs/noc-verifikasi-snmp.md) ·
[GenieACS](docs/genieacs.md)

**Fitur**: [dashboard & grafik NOC](docs/dashboard-noc.md) ·
[alarm NOC](docs/alarm-noc.md) ·
[halaman isolir & cek tagihan](docs/halaman-isolir.md) ·
[portal pelanggan](docs/portal-pelanggan.md) ·
[Kotak Masuk WhatsApp](docs/kotak-masuk-wa.md) ·
[pembayaran online](docs/payment-gateway.md) ·
[voucher hotspot](docs/hotspot-voucher.md) ·
[laporan & ekspor](docs/laporan.md) ·
[PWA teknisi](docs/pwa-teknisi.md)

**Pengembang & QA**: [uji E2E Playwright](docs/e2e.md) ·
[QA tampilan](docs/qa-tampilan.md) ·
[ROADMAP](ROADMAP.md) ·
[SECURITY.md](SECURITY.md)

## Keamanan

Repo ini publik: tidak ada kredensial maupun data pelanggan di dalamnya. Ringkasnya:

- Rahasia hanya di `.env` (di-ignore). Export spreadsheet berisi data pribadi disimpan di `data/` (di-ignore).
- Kredensial OLT/MikroTik, password PPPoE, dan superadmin ONT dienkripsi AES-256-GCM dan tidak pernah dikirim ke browser.
- Pendaftaran akun publik dimatikan; port layanan hanya di-bind ke `127.0.0.1`.
- CI menjalankan [gitleaks](https://github.com/gitleaks/gitleaks) di setiap push.

Menemukan celah? Baca [SECURITY.md](SECURITY.md). Jangan laporkan lewat issue publik.

## Roadmap

Progres lengkap per fase, tugas yang sedang dikerjakan, dan log harian ada di **[ROADMAP.md](ROADMAP.md)**.

| Fase | Fokus | Status |
|---|---|---|
| 0 | Fondasi | ✅ selesai |
| 1 | Topologi & peta | ✅ selesai |
| 2 | Operasional PSB (lead, WO, PWA teknisi, WhatsApp) | ✅ selesai |
| 3 | Billing & isolir MikroTik | 🔄 90% (isolir masih dry-run; parallel run menunggu owner) |
| 4 | Inventaris & aset ONT | ✅ selesai |
| 5 | NOC (SNMP ZTE, traffic, alarm, provisioning) | ✅ selesai (poller & live OLT menunggu owner) |
| 6 | Fitur lanjutan (helpdesk, portal, gateway, hotspot, GenieACS, laporan) | ✅ selesai (gateway, hotspot & ACS mati/dry-run) |
| 7 | Kualitas & kesiapan go-live (E2E, keamanan, UAT, panduan, uji beban) | ✅ selesai |
| – | Deploy & operasional | 🔄 16% (artefak siap, belum di server) |

## Lisensi

[PROPRIETARY](LICENSE)

Hak Cipta © 2026 OMVI. Seluruh Hak Dilindungi Undang-Undang.

Repositori ini dipublikasikan secara terbuka hanya untuk tujuan melihat dan mempelajari struktur kode sumber.
Publikasi repositori ini tidak memberikan izin atau hak kepada pihak mana pun untuk:

- Menggunakan atau menjalankan perangkat lunak ini.
- Menyalin, memperbanyak, atau mendistribusikan kode sumber, baik sebagian maupun seluruhnya.
- Mengubah, memodifikasi, atau membuat karya turunan dari perangkat lunak ini.
- Meng-hosting, menerapkan, atau mengoperasikan perangkat lunak ini untuk tujuan apa pun.
- Menjual, memberikan sublisensi, atau memanfaatkan perangkat lunak ini untuk kepentingan komersial.

Setiap bentuk penggunaan di luar hak akses untuk melihat kode sumber memerlukan persetujuan tertulis terlebih dahulu dari OMVI.
Seluruh hak kekayaan intelektual atas perangkat lunak ini, termasuk kode sumber, desain, struktur sistem, dan dokumentasi yang dimiliki Omahvisual, tetap menjadi hak eksklusif OMVI.

Dilarang menggunakan, menyalin, memodifikasi, atau mendistribusikan perangkat lunak ini tanpa izin tertulis dari OMVI.
