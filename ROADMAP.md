# Roadmap & Progres OMVI ERP

Dokumen ini diperbarui setiap kali satu tugas selesai, jadi progres bisa dipantau dari sini atau dari
[riwayat commit](https://github.com/Xyio24/erp-omvi-wifi/commits/main).

**Terakhir diperbarui:** 14 Desember 2026

Keterangan: ✅ selesai · 🔄 sedang dikerjakan · ⬜ belum dimulai

## Ringkasan

| Fase | Fokus | Progres | |
|---|---|---|---|
| 0 | Fondasi | ██████████ 100% | 8/8 ✅ |
| 1 | Topologi & peta | ████████░░ 75% | 6/8 |
| 2 | Operasional PSB | ██████░░░░ 60% | 6/10 🔄 |
| 3 | Billing & isolir (cutover dari spreadsheet) | ██░░░░░░░░ 22% | 2/9 |
| 4 | Inventaris & aset ONT | ░░░░░░░░░░ 0% | 0/5 |
| 5 | NOC (MikroTik, OLT ZTE, ONT) | █░░░░░░░░░ 14% | 1/7 |
| 6 | Fitur lanjutan | ░░░░░░░░░░ 0% | 0/5 |
| – | Deploy & operasional | ██░░░░░░░░ 16% | 1/6 |
| | **Total** | ████░░░░░░ **41%** | **24/58** |

## Sedang dikerjakan

Pengerjaan dibagi per **gelombang**. Modul yang tidak saling bergantung dibangun paralel,
lalu digabung, dites penuh, di-review, dan diperbaiki sebelum di-push.

✅ **Gelombang 1 selesai**: pelanggan & profil 360°, lead & coverage, upload foto & lampiran,
WhatsApp (antrean WAHA + manual), driver MikroTik & OLT ZTE (dengan simulator), artefak deploy,
skrip migrasi pelanggan (dry-run). Rinciannya di [Log progres](#log-progres).

🔄 **Gelombang 2** (dibangun paralel):
- Work order inti (RK/ODP/PSB/gangguan, riwayat lengkap) + konversi lead → WO PSB
- Kasir & billing: pembayaran, nominal & jatuh tempo otomatis, kuitansi
- Integrasi MikroTik ke aplikasi: secret PPPoE, isolir & buka isolir (default dry-run)
- Keuangan: buku kas per akun, fee PSB/AE, cashback, kasbon
- Inventaris & aset ONT: master barang, stok masuk/keluar, kode aset, QC
- Migrasi LOG Payment, buku kas & stok dari spreadsheet (dry-run)
- Poller NOC: status ONU & redaman PON (SNMP ZTE)

**Berikutnya (gelombang 3):** PWA teknisi, validasi super admin, job isolir & reminder + halaman isolir,
helpdesk, provisioning & remote ONU, dashboard NOC & bisnis, migrasi work order terbuka.

## Butuh keputusan Anda

Pertanyaan yang muncul selama pengerjaan dikumpulkan di sini. Selama belum diputuskan,
dipakai pilihan paling aman (fitur nonaktif / dry-run).

| # | Pertanyaan | Sementara dipakai |
|---|---|---|
| 3 | Password PPPoE lama dipakai bersama semua pelanggan. Simpan apa adanya (terenkripsi, isi `LEGACY_PPPOE_PASSWORD` di `.env`) sebelum migrasi, atau jadwalkan penggantian ke password unik per pelanggan? | Kosong: password PPPoE hasil migrasi tidak diisi; bisa diisi belakangan dengan `--update` |
| 4 | Baris WO pasang baru yang belum divalidasi (saat ini 3) dimigrasi sebagai layanan "menunggu pemasangan" (tidak ditagih). Atau langsung aktif sejak tanggal PSB? | Menunggu pemasangan; diaktifkan lewat alur PSB di ERP |
| 5 | Kolom Expired kosong dianggap FASUM (aturan migrasi), padahal rumus sheet lama menganggapnya ISOLIR. Tetap begitu? (Saat ini tidak ada baris seperti ini.) | FASUM, dengan peringatan per sel di laporan |
| 6 | Pilihan versi modem Fiberhome di sheet belum ada di tabel model ONT. Perlu ditambahkan (nama & prefix kode aset)? | Tidak ditambahkan; hanya dilaporkan karena belum dipakai pelanggan |
| 7 | Link foto KTP di form pemasangan baru perlu dimigrasi sebagai lampiran pelanggan? | Tidak dimigrasi (data sensitif) |
| 8 | Apakah Sales/AE perlu akses baca data pelanggan (mis. nama & status saja)? | Sales tidak bisa membuka modul Pelanggan; di peta hanya melihat titik, status & ODP tanpa identitas |
| 9 | Pohon Topologi masih menampilkan ID & nama pelanggan di port ODP untuk semua peran, termasuk sales. Perlu disembunyikan untuk sales? | Dibiarkan seperti semula |
| 10 | Perubahan status manual (isolir/buka isolir) saat ini hanya dicatat, tidak mengubah MikroTik. Setelah integrasi MikroTik aktif, apakah status manual harus langsung mengisolir di router? | Hanya dicatat di riwayat isolir ("Router tidak diubah") |
| 11 | Bolehkah sales membatalkan sendiri lead miliknya yang masih Baru? | Boleh selama status Baru; jadwalkan & tolak hanya admin |
| 12 | Radius coverage bawaan 250 m (garis lurus) dan 5 kandidat ODP sudah sesuai kondisi lapangan? | 250 m & 5 kandidat; bisa diubah di Pengaturan |
| 13 | Lead yang sudah dijadwalkan tidak bisa dihapus (hanya dibatalkan/ditolak). Setuju? | Hapus hanya untuk lead Baru/Ditolak/Dibatalkan yang belum punya WO |
| 14 | Foto KTP hanya bisa dibuka admin (owner & super admin selalu boleh); kasir/teknisi/sales tetap boleh mengunggah. Sudah sesuai? | Ya; file KTP juga tidak disimpan di cache browser |
| 15 | Kalau RK/ODP dihapus, semua fotonya ikut terhapus permanen. Atau penghapusan ditolak selama masih ada foto? | Ikut terhapus (hanya admin) dan tercatat di audit log |
| 16 | Di server produksi, `STORAGE_DIR` diarahkan ke folder mana (yang ikut di-backup)? Perlu pindah ke penyimpanan S3-compatible (R2/MinIO)? | Disk lokal `<repo>/storage`; adapter siap diganti S3 |
| 17 | Kapan kirim WhatsApp otomatis boleh diaktifkan? Disarankan setelah WAHA di-scan dan dites ke nomor sendiri | Mati; pesan otomatis berstatus Ditahan, kirim manual (wa.me) tetap bisa |
| 18 | Batas 200 pesan/hari dan jeda acak 5–20 detik sudah sesuai untuk nomor WhatsApp kantor? | 200/hari, jeda 5–20 detik |
| 19 | Template ALARM_NOC hanya untuk kirim otomatis. Boleh juga dikirim manual saat WAHA mati? | Hanya otomatis; admin bisa mengubahnya di Template Pesan |
| 20 | Siapa yang boleh mengelola grup tujuan WhatsApp (grup teknisi/NOC)? | Admin & NOC (owner/super admin selalu boleh); kasir hanya melihat |
| 21 | Apakah router MikroTik sudah punya sertifikat untuk api-ssl? Driver mewajibkan TLS (self-signed + pin sidik jari SHA-256, atau CA) | TLS port 8729 wajib; self-signed hanya dengan pin sidik jari |
| 22 | Kapan mode live MikroTik (perintah benar-benar dikirim ke router) boleh diaktifkan, dan per router atau global? | Dry-run; live hanya bila diminta eksplisit, belum ada setting |
| 23 | Apa nama profil isolir di router (mis. "ISOLIR") dan apakah sama untuk semua router? | Dikirim sebagai parameter; belum disimpan di Pengaturan |
| 24 | Boleh dibuatkan akun API khusus ERP di router dengan hak minimum (read, write, api)? | Driver tidak bergantung akun tertentu; disarankan akun khusus |
| 25 | OID SNMP ZTE (status ONU, Rx ONU/OLT) perlu diverifikasi dengan snmpwalk ke OLT asli: boleh dijalankan dari server NOC, siapa yang menjalankan, dan apa versi firmware C320/C300? | Profil SNMP bawaan ditandai belum terverifikasi; nilainya bisa ditimpa lewat pengaturan |
| 26 | Setelah provisioning ONU, apakah konfigurasi OLT perlu disimpan otomatis dengan perintah `write`? | Tidak (sama dengan template lama); bisa ditambah lewat template override |
| 27 | Format SSID hotspot = prefix pengaturan + ID pelanggan (mis. `OMVI-<ID>`) sudah benar? | Ya; bisa diganti per pelanggan |
| 28 | OLT diakses lewat telnet atau SSH, dan akhiran baris CLI-nya `\n` atau `\r\n`? | Telnet port 23 dengan `\n`; SSH tersedia dengan pin host key |
| 29 | Bolehkah server reboot otomatis (03:30) bila update keamanan kernel membutuhkannya? | Tidak; reboot manual oleh admin |
| 30 | Backup off-site memakai apa: Google Drive (rclone), S3/R2/B2, atau SFTP ke server lain? | Belum dikonfigurasi; backup gagal dengan pesan jelas sampai repositori diisi |
| 31 | Apakah salinan `.env.production` (berisi kunci enkripsi) ikut dimasukkan ke backup restic yang terenkripsi? | Tidak; disimpan di password manager |
| 32 | Akses dari internet lewat Cloudflare Tunnel atau HTTPS langsung (port 80/443 dibuka)? | Cloudflare Tunnel; tidak ada port yang dibuka |
| 33 | Perlu lapisan login tambahan Cloudflare Access (mis. hanya email karyawan)? | Tidak dikonfigurasi; hanya disarankan di panduan deploy |
| 34 | Matikan login SSH dengan password (hanya SSH key)? | Belum, agar tidak terkunci; aktifkan setelah key terpasang |
| 35 | Versi image WAHA dikunci ke versi tertentu? | `latest` lewat variabel `WAHA_IMAGE`; panduan menyarankan dikunci |
| 36 | Retensi backup 7 harian, 4 mingguan, 12 bulanan sudah sesuai? | Ya, 7/4/12 (bisa diubah di `backup.env`) |

### Sudah diputuskan

| # | Keputusan | Tanggal |
|---|---|---|
| 1 | Pakai Valkey 9 (dev, produksi & CI); PR #1 Dependabot digantikan commit langsung | 14 Des 2026 |
| 2 | Migrasi pelanggan dijalankan (`--apply`) ke database lokal `omvi` | 14 Des 2026 |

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

## Fase 1: Topologi & peta

- [x] CRUD OLT, PON, area, RK, ODP dengan kode otomatis & batas kapasitas (2 RK/area, 8 port)
- [x] Pohon topologi OLT → PON → RK → ODP
- [x] Peta jaringan: layer area, OLT, RK, ODP (warna = sisa port), pelanggan, garis distribusi
- [x] Cari ODP terdekat yang masih punya port kosong
- [x] Input koordinat toleran format lapangan (pemisah campur, urutan terbalik, Plus Code, GPS)
- [x] Skrip migrasi topologi dari spreadsheet (area, RK, ODP, redaman, foto) dengan dry-run & laporan
- [ ] Pilih koordinat langsung di peta pada form RK/ODP
- [ ] Gambar & edit jalur kabel di peta

## Fase 2: Operasional PSB 🔄

- [x] Menu Template Pesan WhatsApp (edit, pratinjau, kembalikan ke bawaan)
- [x] Lead & sales: form AE, pipeline, cek coverage otomatis
- [x] Data pelanggan & profil 360° (layanan, lokasi topologi, perangkat, tagihan)
- [x] Upload foto & lampiran (penyimpanan lokal aman)
- [ ] Work order RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus)
- [ ] PWA teknisi: foto, GPS, redaman, material, SN ONT dari HP
- [ ] Validasi super admin dengan checklist kelengkapan
- [x] Kirim WhatsApp: otomatis via WAHA (antrean, rate-limit) & manual (wa.me)
- [x] Skrip migrasi pelanggan & ONU (dry-run siap, apply menunggu persetujuan)
- [ ] Migrasi work order terbuka

## Fase 3: Billing & isolir (titik cutover dari spreadsheet)

- [x] Aturan jatuh tempo, status & masa isolir (`packages/core`, teruji)
- [ ] Kasir: pembayaran, nominal & jatuh tempo otomatis, kuitansi
- [x] Driver MikroTik (RouterOS API) + simulator
- [ ] Integrasi MikroTik ke aplikasi: secret PPPoE, isolir & buka isolir otomatis
- [ ] Job harian isolir & reminder H-n
- [ ] Halaman isolir untuk pelanggan
- [ ] Buku kas per akun, fee PSB/AE, cashback, kasbon
- [ ] Migrasi LOG Payment & buku kas
- [ ] Parallel run 1 siklus tagihan, lalu cutover dari spreadsheet

## Fase 4: Inventaris & aset ONT

- [ ] Master barang, stok masuk/keluar
- [ ] Aset ONT: kode PREFIX-NNN, QC, kredensial superadmin terenkripsi
- [ ] Potong stok otomatis dari work order
- [ ] RAB → pembelian → stok masuk, peringatan stok menipis
- [ ] Migrasi STOCK BARANG

## Fase 5: NOC

- [x] Driver OLT ZTE C320/C300 (template, sesi CLI, parser, simulator)
- [ ] Poller SNMP ZTE C320/C300: status ONU & redaman PON
- [ ] Traffic pelanggan dari MikroTik + grafik live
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
- [ ] HTTPS dengan Caddy + akses luar lewat Cloudflare Tunnel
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
