# Roadmap & Progres OMVI ERP

Dokumen ini diperbarui setiap kali satu tugas selesai, jadi progres bisa dipantau dari sini atau dari
[riwayat commit](https://github.com/Xyio24/erp-omvi-wifi/commits/main).

**Terakhir diperbarui:** 14 Desember 2026

Keterangan: ✅ selesai · 🔄 sedang dikerjakan · ⬜ belum dimulai

## Ringkasan

| Fase | Fokus | Progres | |
|---|---|---|---|
| 0 | Fondasi | ██████████ 100% | 8/8 ✅ |
| 1 | Topologi & peta | ███████░░░ 75% | 6/8 |
| 2 | Operasional PSB | █░░░░░░░░░ 12% | 1/8 🔄 |
| 3 | Billing & isolir (cutover dari spreadsheet) | █░░░░░░░░░ 12% | 1/8 |
| 4 | Inventaris & aset ONT | ░░░░░░░░░░ 0% | 0/5 |
| 5 | NOC (MikroTik, OLT ZTE, ONT) | ░░░░░░░░░░ 0% | 0/6 |
| 6 | Fitur lanjutan | ░░░░░░░░░░ 0% | 0/5 |
| – | Deploy & operasional | ░░░░░░░░░░ 0% | 0/5 |
| | **Total** | ███░░░░░░░ **30%** | **16/53** |

## Sedang dikerjakan

Pengerjaan dibagi per **gelombang**. Modul yang tidak saling bergantung dibangun paralel,
lalu digabung, dites penuh, di-review, dan diperbaiki sebelum di-push.

🔄 **Gelombang 1** (dibangun paralel):
- Pelanggan & layanan (daftar, profil 360°, ID pelanggan, port ODP, PPPoE)
- Lead & sales + cek coverage ODP
- Upload foto & lampiran (penyimpanan lokal)
- WhatsApp: antrean pesan (worker), WAHA, mode manual, log pesan
- Driver MikroTik (RouterOS API) & driver OLT ZTE C320/C300 (dengan simulator untuk tes)
- Artefak deploy produksi (Docker, Caddy, Cloudflare Tunnel, backup, hardening server)
- Skrip migrasi data pelanggan (dry-run)

**Berikutnya:** work order + PWA teknisi, kasir & billing, integrasi MikroTik, keuangan, inventaris, NOC.

## Butuh keputusan Anda

Pertanyaan yang muncul selama pengerjaan dikumpulkan di sini. Selama belum diputuskan,
dipakai pilihan paling aman (fitur nonaktif / dry-run).

| # | Pertanyaan | Sementara dipakai |
|---|---|---|
| 1 | Merge PR #1 Dependabot: Valkey 8 → 9 (versi mayor)? | Tetap Valkey 8 |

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
- [ ] Lead & sales: form AE, pipeline, cek coverage otomatis
- [ ] 🔄 Data pelanggan & profil 360° (layanan, lokasi topologi, perangkat, tagihan)
- [ ] Work order RK/ODP/PSB/gangguan dengan riwayat lengkap (tidak pernah dihapus)
- [ ] PWA teknisi: foto, GPS, redaman, material, SN ONT dari HP
- [ ] Validasi super admin dengan checklist kelengkapan
- [ ] Kirim WhatsApp: otomatis via WAHA (antrean, rate-limit) & manual (wa.me)
- [ ] Migrasi pelanggan, ONU & work order terbuka dari spreadsheet

## Fase 3: Billing & isolir (titik cutover dari spreadsheet)

- [x] Aturan jatuh tempo, status & masa isolir (`packages/core`, teruji)
- [ ] Kasir: pembayaran, nominal & jatuh tempo otomatis, kuitansi
- [ ] Integrasi MikroTik: secret PPPoE, isolir & buka isolir otomatis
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
