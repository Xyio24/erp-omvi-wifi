# Roadmap & Progres OMVI ERP

Dokumen ini diperbarui setiap kali satu tugas selesai, jadi progres bisa dipantau dari sini atau dari
[riwayat commit](https://github.com/Xyio24/erp-omvi-wifi/commits/main).

**Terakhir diperbarui:** 14 Desember 2026

Keterangan: ✅ selesai · 🔄 sedang dikerjakan · ⬜ belum dimulai

## Ringkasan

| Fase | Fokus | Progres | |
|---|---|---|---|
| 0 | Fondasi | ██████████ 100% | 8/8 ✅ |
| 1 | Topologi & peta | ██████████ 100% | 8/8 ✅ |
| 2 | Operasional PSB | ███████░░░ 72% | 8/11 🔄 |
| 3 | Billing & isolir (cutover dari spreadsheet) | ███████░░░ 70% | 7/10 |
| 4 | Inventaris & aset ONT | ████████░░ 80% | 4/5 |
| 5 | NOC (MikroTik, OLT ZTE, ONT) | ████░░░░░░ 37% | 3/8 |
| 6 | Fitur lanjutan | ░░░░░░░░░░ 0% | 0/5 |
| – | Deploy & operasional | ███░░░░░░░ 28% | 2/7 |
| | **Total** | ██████░░░░ **64%** | **40/62** |

## Sedang dikerjakan

Pengerjaan dibagi per **gelombang**. Modul yang tidak saling bergantung dibangun paralel,
lalu digabung, dites penuh, di-review, dan diperbaiki sebelum di-push.

✅ **Gelombang 1 selesai**: pelanggan & profil 360°, lead & coverage, upload foto & lampiran,
WhatsApp (antrean WAHA + manual), driver MikroTik & OLT ZTE (dengan simulator), artefak deploy,
skrip migrasi pelanggan (dry-run).

✅ **Gelombang 2 selesai**: work order inti + konversi lead, kasir & billing, integrasi MikroTik
(dry-run), keuangan, inventaris & aset ONT, poller NOC, editor peta, hak akses sesuai keputusan owner,
konfigurasi deploy on-prem, skrip migrasi pembayaran/kas/stok (dry-run). Rinciannya di [Log progres](#log-progres).

🔄 **Gelombang 3** (berikutnya):
- PWA teknisi: submit WO dari HP, mode offline
- Validasi super admin + aktivasi otomatis (pelanggan aktif, pembayaran pertama, potong stok, secret PPPoE, fee)
- Job harian isolir & reminder + halaman isolir
- Helpdesk / tiket
- Provisioning ONU + remote ONU/PPPoE
- Dashboard NOC & dashboard bisnis

## Butuh keputusan Anda

Pertanyaan yang muncul selama pengerjaan dikumpulkan di sini. Selama belum diputuskan,
dipakai pilihan paling aman (fitur nonaktif / dry-run).

| # | Pertanyaan | Sementara dipakai |
|---|---|---|
| 35 | Versi image WAHA dikunci ke versi tertentu? | `latest` lewat variabel `WAHA_IMAGE`; panduan menyarankan dikunci |
| 37 | Jalankan migrasi pembayaran, buku kas & stok (`--apply`) ke database lokal? | Baru dry-run, belum disimpan |
| 38 | Aktifkan poller NOC ke OLT & MikroTik asli (SNMP read-only)? Interval bawaan (ONU 60 dtk, redaman 300 dtk, traffic 300 dtk, 2 perangkat bersamaan) sudah sesuai, dan aktif otomatis di produksi setelah verifikasi? | Poller nonaktif; diaktifkan manual di Pengaturan > Poller NOC |
| 39 | Sales perlu melihat tagihan di profil pelanggan? | Sales tidak melihat tagihan, riwayat isolir, lampiran & audit |
| 40 | Admin perlu bisa melihat password PPPoE (bukan hanya membuat ulang)? Password manual hanya owner/super admin | Admin hanya membuat ulang; dibuka owner/super admin/NOC (diaudit) |
| 41 | Aturan tunda isolir sesuai: maksimal 60 hari, alasan wajib, hanya layanan aktif non-FASUM, hilang otomatis saat status berubah? | Ya, seperti itu |
| 42 | Nomor WhatsApp admin untuk SSID hotspot belum diisi; mohon isi di Pengaturan > Perusahaan. Format nomor 62812... (bukan 0812...) setuju? | SSID `OMVI-62812...`; kosong berarti `OMVI` dengan peringatan |
| 43 | Perlu toleransi hari sebelum isolir otomatis (graceDays)? | 0 hari, hanya berlaku di mode otomatis |
| 44 | Berapa alamat IP NPM di LAN (untuk `TRUSTED_PROXY`, `NPM_IP`, `NPM_BIND`)? | Semua 127.0.0.1: sumber lain ditolak sampai IP NPM diisi |
| 45 | Apakah NPM sudah memulihkan IP asli klien dari Cloudflare? | Ya (lewat X-Forwarded-For); `CLIENT_IP_HEADER` bisa diganti, lihat `docs/deploy.md` |
| 46 | NAS kantor memakai SFTP, NFS, atau SMB? Apa path/host-nya? | Dua opsi didokumentasikan di `backup.env.example`; belum ada yang aktif |
| 47 | Apa chat ID grup WhatsApp NOC (`noc_group`) untuk notifikasi reboot? | Memakai pengaturan yang ada; bila kosong notifikasi dilewati, banner di aplikasi tetap muncul |
| 48 | Jendela reboot 02:30-05:00 WIB sesuai, dan perlu layanan lain (selain backup) yang menunda reboot? | 02:30 WIB selama 150 menit; ditunda saat backup berjalan; bisa diubah di `host.env` |
| 49 | Setelah WO PSB dibatalkan, lead kembali Dijadwalkan (bukan Dibatalkan)? | Kembali Dijadwalkan; ID pelanggan yang sudah terbit tidak dipakai ulang |
| 50 | NOC perlu boleh mengunggah foto ke WO gangguan? | Tidak diubah |
| 51 | Seed dijalankan ulang saat deploy produksi agar template WO_UMUM & setting work_orders terbuat? | Tidak otomatis; seed idempoten, dijalankan integrator |
| 52 | Pembayaran tunai ke akun kas tunai bersama atau laci kas per kasir? | Satu akun kas tunai bersama; rekap setoran per kasir |
| 53 | Pembayaran hasil migrasi tidak bisa dibatalkan (void) dari ERP; koreksi lewat edit jatuh tempo manual. Sesuai? | Ya, tidak bisa di-void |
| 54 | Kuitansi perlu alamat kantor dan logo? | Tanpa alamat & logo (pengaturan company belum punya kolom alamat) |
| 55 | Perlu tombol adopsi massal secret hasil migrasi? | Tidak; adopsi per baris di Rekonsiliasi dengan pratinjau selisih |
| 56 | Batas tulis per router 60 perintah/menit sesuai? | 60/menit, antre maksimal 15 detik lalu job dicoba ulang |
| 57 | Password PPPoE di ERP untuk pelanggan migrasi sama dengan yang di router? | Sinkron biasa tidak menimpa password secret yang ada; ditulis hanya saat diganti di ERP atau dicentang manual |
| 58 | Kapan router pertama boleh diberi izin live? Perlu daftar periksa tambahan di luar `docs/mikrotik.md`? | Dry-run global menyala; live per router dinyalakan owner setelah prasyarat siap |
| 59 | Berapa nominal fee PSB, fee AE dan cashback (Pengaturan > Fee & cashback)? | Semua 0; fee dicatat otomatis setelah diisi, atau manual di tab Fee & Cashback |
| 60 | Kasir boleh melihat laba rugi dan arus kas per kategori? | Tidak; kasir hanya rekening koran & setoran kasir |
| 61 | Kasbon dihitung sebagai biaya di laba rugi? | Tidak; kasbon piutang pegawai, hanya potongan dari fee yang jadi beban fee |
| 62 | Siapa yang mengecek & mengategorikan baris kas hasil migrasi yang ditandai perlu dicek, dan kapan? | Admin lewat filter Perlu dicek di Buku Kas; tanpa pemetaan otomatis |
| 63 | Pembatalan/penghapusan baris RAB diganti dialog khusus? | Tetap prompt/confirm bawaan browser |
| 64 | Admin juga boleh menyetujui RAB? | Hanya owner/super admin yang menyetujui |
| 65 | Siapa di NOC yang menjalankan verify-snmp dan menandai profil verified? Perlu form di web? | Lewat `PUT /api/settings/noc_snmp_profile` (owner/super admin); belum ada form |
| 66 | Poller untuk router MikroTik dengan sertifikat self-signed perlu didukung (pin sidik jari di data perangkat)? | Belum; router TLS divalidasi dengan CA standar |
| 67 | Teknisi boleh menggambar/mengubah jalur kabel? | Hanya admin & NOC; peran lain hanya membaca |
| 68 | Penautan baris fee/kasbon di buku kas ke pegawai: kasus mana yang dipakai (di data asli tidak ada nama yang cocok persis)? | Hanya kecocokan yakin (persis/salah ketik ringan); selebihnya label teks |
| 69 | Password superadmin ONT hasil migrasi dirotasi setelah migrasi atau dipakai apa adanya? | Disimpan apa adanya (terenkripsi); tanpa rotasi otomatis |

### Sudah diputuskan

| # | Keputusan | Tanggal |
|---|---|---|
| 1 | Pakai Valkey 9 (dev, produksi & CI); PR #1 Dependabot digantikan commit langsung | 14 Des 2026 |
| 2 | Migrasi pelanggan dijalankan (`--apply`) ke database lokal `omvi` | 14 Des 2026 |

| 3 | Password PPPoE unik dibuat sistem, bisa dilihat owner/super admin/NOC | 14 Des 2026 |
| 4 | WO pasang baru yang belum divalidasi = aktif sejak tanggal PSB | 14 Des 2026 |
| 5 | FASUM tetap FASUM | 14 Des 2026 |
| 6 | Fiberhome tidak dipakai (ZTE F609 V1-V3, F670L, F672Y & seri ZTE lain) | 14 Des 2026 |
| 7 | Link foto KTP ikut dimigrasi | 14 Des 2026 |
| 8 | Sales boleh membaca data pelanggan | 14 Des 2026 |
| 9 | Pohon topologi tetap menampilkan ID & nama | 14 Des 2026 |
| 10 | Isolir manual dulu, ada pilihan otomatis/manual + tunda isolir per pelanggan | 14 Des 2026 |
| 11 | Sales boleh membatalkan lead Baru miliknya | 14 Des 2026 |
| 12 | Radius coverage 250 m & 5 kandidat ODP sudah sesuai | 14 Des 2026 |
| 13 | Lead terjadwal tidak bisa dihapus, hanya dibatalkan/ditolak (setuju) | 14 Des 2026 |
| 14 | Isi KTP boleh dilihat kasir, tidak untuk teknisi & sales | 14 Des 2026 |
| 15 | Foto ikut terhapus bersama RK/ODP | 14 Des 2026 |
| 16 | Storage di disk lokal server, di-backup ke NAS | 14 Des 2026 |
| 17 | WhatsApp manual dulu, WAHA tetap disiapkan | 14 Des 2026 |
| 18 | Batas 200 pesan/hari & jeda 5-20 detik | 14 Des 2026 |
| 19 | ALARM_NOC hanya otomatis | 14 Des 2026 |
| 20 | Kelola grup tujuan WhatsApp: admin & NOC | 14 Des 2026 |
| 22 | Mode live MikroTik boleh, dengan verifikasi ketat di backend | 14 Des 2026 |
| 23 | Profil isolir bernama ISOLIR | 14 Des 2026 |
| 24 | Akun API khusus ERP di router | 14 Des 2026 |
| 25 | Verifikasi OID SNMP dijalankan NOC | 14 Des 2026 |
| 26 | Konfigurasi OLT otomatis di-write setelah provisioning | 14 Des 2026 |
| 27 | SSID OMVI-<nomor WA admin> | 14 Des 2026 |
| 28 | Telnet di jaringan lokal (VPN untuk akses luar) | 14 Des 2026 |
| 29 | Reboot kernel dengan notifikasi & konfirmasi NOC | 14 Des 2026 |
| 30 | Backup ke NAS kantor | 14 Des 2026 |
| 31 | NAS menyimpan semuanya, termasuk .env.production | 14 Des 2026 |
| 32 | Cloudflare -> IP publik -> Nginx Proxy Manager -> server lokal; 80/443 hanya ke NPM | 14 Des 2026 |
| 33 | Cloudflare Access tidak perlu | 14 Des 2026 |
| 34 | Login SSH dengan password belum dimatikan | 14 Des 2026 |
| 36 | Backup harian di jam malam | 14 Des 2026 |
| 70 | WAHA: 1 container per server, digabung dengan ERP masing-masing (tanpa WAHA bersama/multi-sesi) | 14 Des 2026 |

## Prasyarat sebelum go-live

- [x] Sertifikat api-ssl & akun API khusus ERP di router MikroTik (port 8729 dari server ERP sudah diverifikasi, 14 Des 2026)
- [ ] Sidik jari sertifikat router dicatat dan mode live diaktifkan per router oleh owner (lihat `docs/mikrotik.md`)
- [ ] Profil ISOLIR sudah ada di router dan diuji dengan satu pelanggan percobaan
- [ ] Alamat IP Nginx Proxy Manager diisi di `.env.production` (`TRUSTED_PROXY`, `NPM_IP`, `NPM_BIND`)
- [ ] Tujuan backup NAS dipilih & diisi di `backup.env`, lalu uji restore
- [ ] Salinan `.env.production` dan kunci enkripsi tersimpan aman di NAS
- [ ] Nomor WhatsApp admin & chat ID grup NOC diisi di Pengaturan
- [ ] Nominal fee PSB/AE & cashback diisi di Pengaturan
- [ ] OID SNMP ZTE diverifikasi NOC sebelum poller diaktifkan
- [x] Konfigurasi on-prem: NPM, backup harian ke NAS, notifikasi reboot ke NOC (artefak siap, belum dijalankan)
- [ ] Server Ubuntu, hardening & seed produksi dijalankan sesuai `docs/deploy.md`

---

## Fase 0: Fondasi ✅

- [x] Monorepo pnpm + TypeScript (apps/api, apps/web, packages/core, packages/db)
- [x] Docker Compose development: PostgreSQL 18 + PostGIS + TimescaleDB, Valkey, WAHA
- [x] Skema database semua modul + migrasi (hypertable NOC, view saldo stok & kas) + seed awal
- [x] Login & sesi (better-auth), hak akses 7 peran (RBAC), audit log
- [x] Enkripsi kredensial perangkat, PPPoE & ONT (AES-256-GCM)
- [x] Layout web, halaman login & dashboard awal
- [x] Menu Pengaturan & Pegawai
- [x] Repo publik aman: CI (typecheck, tes, build), gitleaks, Dependabot, CodeQL, secret scanning

## Fase 1: Topologi & peta ✅

- [x] CRUD OLT, PON, area, RK, ODP dengan kode otomatis & batas kapasitas (2 RK/area, 8 port)
- [x] Pohon topologi OLT → PON → RK → ODP
- [x] Peta jaringan: layer area, OLT, RK, ODP (warna = sisa port), pelanggan, garis distribusi
- [x] Cari ODP terdekat yang masih punya port kosong
- [x] Input koordinat toleran format lapangan (pemisah campur, urutan terbalik, Plus Code, GPS)
- [x] Skrip migrasi topologi dari spreadsheet (area, RK, ODP, redaman, foto) dengan dry-run & laporan
- [x] Pilih koordinat langsung di peta pada form RK/ODP
- [x] Gambar & edit jalur kabel di peta

## Fase 2: Operasional PSB 🔄

- [x] Menu Template Pesan WhatsApp (edit, pratinjau, kembalikan ke bawaan)
- [x] Lead & sales: form AE, pipeline, cek coverage otomatis
- [x] Data pelanggan & profil 360° (layanan, lokasi topologi, perangkat, tagihan)
- [x] Upload foto & lampiran (penyimpanan lokal aman)
- [x] Work order RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus)
- [ ] PWA teknisi: foto, GPS, redaman, material, SN ONT dari HP
- [ ] Validasi super admin dengan checklist kelengkapan
- [x] Kirim WhatsApp: otomatis via WAHA (antrean, rate-limit) & manual (wa.me)
- [x] Skrip migrasi pelanggan & ONU (dry-run siap, apply menunggu persetujuan)
- [ ] Migrasi work order terbuka
- [x] Hak akses sesuai keputusan owner, password PPPoE unik buatan sistem

## Fase 3: Billing & isolir (titik cutover dari spreadsheet)

- [x] Aturan jatuh tempo, status & masa isolir (`packages/core`, teruji)
- [x] Kasir: pembayaran, nominal & jatuh tempo otomatis, kuitansi
- [x] Driver MikroTik (RouterOS API) + simulator
- [x] Integrasi MikroTik ke aplikasi: secret PPPoE, isolir & buka isolir (dry-run bawaan; live menunggu persetujuan owner)
- [x] Mode isolir manual/otomatis + tunda isolir per pelanggan
- [ ] Job harian isolir & reminder H-n
- [ ] Halaman isolir untuk pelanggan
- [x] Buku kas per akun, fee PSB/AE, cashback, kasbon
- [x] Migrasi LOG Payment & buku kas: skrip siap (dry-run), apply menunggu persetujuan
- [ ] Parallel run 1 siklus tagihan, lalu cutover dari spreadsheet

## Fase 4: Inventaris & aset ONT

- [x] Master barang, stok masuk/keluar
- [x] Aset ONT: kode PREFIX-NNN, QC, kredensial superadmin terenkripsi
- [ ] Potong stok otomatis dari work order
- [x] RAB → pembelian → stok masuk, peringatan stok menipis
- [x] Migrasi STOCK BARANG: skrip siap (dry-run), apply menunggu persetujuan

## Fase 5: NOC

- [x] Driver OLT ZTE C320/C300 (template, sesi CLI, parser, simulator)
- [x] Poller SNMP ZTE C320/C300: status ONU & redaman PON (perangkat lunak siap; verifikasi OID oleh NOC menunggu)
- [x] Pengumpulan traffic pelanggan dari MikroTik
- [ ] Grafik traffic live
- [ ] Alarm dengan korelasi root cause (ONU → ODP → RK → PON → OLT)
- [ ] Tiket otomatis & notifikasi grup WhatsApp NOC
- [ ] Provisioning ONU (pratinjau → eksekusi, default dry-run)
- [ ] Remote ONU (reboot, ganti SSID/password WiFi) & PPPoE

## Fase 6: Fitur lanjutan

- [ ] Helpdesk / tiket gangguan penuh
- [ ] Portal pelanggan
- [ ] Payment gateway QRIS / virtual account
- [ ] GenieACS (TR-069) untuk ONT multi-merk
- [ ] Voucher hotspot

## Deploy & operasional

- [x] Artefak deploy siap (Docker, Caddy, Cloudflare Tunnel, backup, hardening), belum dijalankan di server
- [ ] Server Ubuntu 26.04 + Docker Compose produksi
- [ ] HTTPS & akses luar: Cloudflare -> Nginx Proxy Manager -> server
- [ ] Hardening: ufw, fail2ban, update keamanan otomatis
- [ ] Backup harian off-site + uji restore
- [ ] UAT bersama admin, kasir, teknisi & super admin

---

## Log progres

| Tanggal | Selesai |
|---|---|
| 14 Des 2026 | Fondasi: monorepo, database PostGIS + TimescaleDB, auth & RBAC, audit log, enkripsi kredensial |
| 14 Des 2026 | Topologi OLT/PON/area/RK/ODP, peta jaringan, ODP terdekat, Template Pesan, Pegawai, Pengaturan |
| 14 Des 2026 | Repo publik: data asli dibersihkan, CI + gitleaks + Dependabot + CodeQL aktif |
| 14 Des 2026 | Skrip migrasi topologi selesai: dry-run data asli lolos tanpa error (1 area, 1 RK, 5 ODP, 24 ID pelanggan) |
| 14 Des 2026 | Dependabot alert esbuild (GHSA-67mh-4wv8-2f99) ditutup |
| 14 Des 2026 | Data topologi asli dimigrasikan ke database lokal (1 OLT, 1 area, 1 RK, 5 ODP, 18 foto, 54 titik redaman) |
| 14 Des 2026 | Gelombang 1 — Pelanggan & layanan: daftar + filter, tambah pelanggan dengan pilih port ODP (ID diterbitkan otomatis), profil 360° (layanan, tagihan, perangkat, riwayat, lokasi), PPPoE terenkripsi, riwayat status/isolir |
| 14 Des 2026 | Gelombang 1 — Lead & Sales: papan kanban & tabel, form cepat sales dengan GPS, cek coverage ODP berport kosong (PostGIS, radius di Pengaturan), sales hanya melihat lead miliknya |
| 14 Des 2026 | Gelombang 1 — Upload foto & lampiran: penyimpanan lokal aman, foto diperkecil di browser, galeri di profil pelanggan, lead, RK & ODP; KTP hanya bisa dibuka admin |
| 14 Des 2026 | Gelombang 1 — WhatsApp: menu Pesan WhatsApp (log, tulis dari template, grup tujuan), worker antrean WAHA dengan batas harian & jeda acak, webhook status ber-HMAC; kirim otomatis mati secara bawaan |
| 14 Des 2026 | Gelombang 1 — Driver MikroTik (RouterOS API, TLS + pin sidik jari, PPPoE, isolir, traffic) dan driver OLT ZTE C320/C300 (template provisioning, sesi telnet/SSH, parser, peta OID SNMP); keduanya default dry-run dan dites ke simulator lokal |
| 14 Des 2026 | Gelombang 1 — Artefak deploy produksi: Dockerfile, compose produksi, Caddy, Cloudflare Tunnel, setup server Ubuntu, backup restic + uji restore, rotasi kunci enkripsi, panduan `docs/deploy.md` (belum dijalankan di server) |
| 14 Des 2026 | Gelombang 1 — Skrip migrasi pelanggan, layanan & ONU (`migrate:sheets customers`) dengan dry-run & laporan per sel; apply menunggu persetujuan |
| 14 Des 2026 | Gelombang 1 — Review & perbaikan: 18 temuan diperbaiki; semua tes lulus (core 125, waha 16, mikrotik 148, zte 98, db 10, migrasi 70, worker 21, API 187) dan CI hijau |
| 14 Des 2026 | Valkey 9.2 dipakai di dev, produksi & CI; tes worker & API lulus terhadap Valkey 9 |
| 14 Des 2026 | Data pelanggan asli dimigrasikan ke database lokal: 24 pelanggan (19 aktif, 2 FASUM, 3 menunggu pemasangan), 23 ONU, 117 foto, 46 titik redaman; 0 error, 5 peringatan data sheet |
| 14 Des 2026 | Gelombang 2 — Work order: RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus) dan konversi lead menjadi WO PSB |
| 14 Des 2026 | Gelombang 2 — Kasir & billing: pembayaran, nominal & jatuh tempo otomatis, kuitansi |
| 14 Des 2026 | Gelombang 2 — Integrasi MikroTik: secret PPPoE, isolir & buka isolir manual lewat antrean, rekonsiliasi & adopsi secret, verifikasi tulis ketat; default dry-run |
| 14 Des 2026 | Gelombang 2 — Keuangan: buku kas per akun, setoran kasir, fee PSB/AE, cashback, kasbon, laporan |
| 14 Des 2026 | Gelombang 2 — Inventaris: master barang, stok masuk/keluar, aset ONT (kode PREFIX-NNN, QC, kredensial terenkripsi), RAB, pembelian & peringatan stok menipis |
| 14 Des 2026 | Gelombang 2 — Poller NOC: status ONU, redaman PON & pengumpulan traffic pelanggan (nonaktif bawaan, OID menunggu verifikasi) |
| 14 Des 2026 | Gelombang 2 — Editor peta: pilih koordinat langsung di peta pada form RK/ODP, gambar & edit jalur kabel |
| 14 Des 2026 | Gelombang 2 — Keputusan owner: hak akses sales/kasir, password PPPoE unik, mode isolir manual/otomatis + tunda isolir, SSID hotspot |
| 14 Des 2026 | Gelombang 2 — Deploy on-prem: Nginx Proxy Manager, backup harian ke NAS, notifikasi reboot ke NOC |
| 14 Des 2026 | Gelombang 2 — Skrip migrasi pembayaran, buku kas & stok (dry-run; apply menunggu persetujuan) |
| 14 Des 2026 | Gelombang 2 — Review & perbaikan, semua tes lulus (core 293, api 497, mikrotik 196, zte 102, worker 48, poller 30, migrasi 164) |
| 14 Des 2026 | Migrasi ulang pelanggan (`--apply --update`) ke database lokal: 3 WO pasang baru menjadi aktif sejak tanggal PSB; kini 24 layanan aktif (2 FASUM), 0 error |
