# Runbook cutover: dari parallel run ke go-live

Dokumen ini memandu pemilik dan tim OMVI dari **parallel run** (spreadsheet dan ERP berjalan berdampingan,
[parallel-run.md](parallel-run.md)) sampai **go-live** (spreadsheet berhenti dipakai) dan minggu pertama sesudahnya.
Lembar satu halaman untuk hari-H ada di [cutover-checklist.md](cutover-checklist.md). Uji penerimaan per peran: [uat/](uat/README.md).

Semua contoh memakai nilai fiktif (`erp.example.com`, `192.0.2.x`, "Pelanggan Contoh"). Jangan menyalin kata sandi, kunci,
nomor telepon, atau isi spreadsheet ke dokumen ini, ke catatan rapat, atau ke repo (repo ini publik).

## Daftar isi

1. [Prinsip dan peran](#1-prinsip-dan-peran)
2. [Prasyarat sebelum go-live](#2-prasyarat-sebelum-go-live)
3. [Jadwal](#3-jadwal)
4. [Membekukan spreadsheet](#4-membekukan-spreadsheet)
5. [Export akhir](#5-export-akhir)
6. [Backup sebelum migrasi](#6-backup-sebelum-migrasi)
7. [Urutan migrasi dan titik persetujuan](#7-urutan-migrasi-dan-titik-persetujuan)
8. [Verifikasi dengan compare](#8-verifikasi-dengan-compare)
9. [Menyalakan mode live satu per satu](#9-menyalakan-mode-live-satu-per-satu)
10. [Rencana rollback](#10-rencana-rollback)
11. [Pesan ke teknisi dan pelanggan](#11-pesan-ke-teknisi-dan-pelanggan)
12. [Pemantauan hari pertama dan minggu pertama](#12-pemantauan-hari-pertama-dan-minggu-pertama)
13. [Setelah go-live](#13-setelah-go-live)

## 1. Prinsip dan peran

- **Satu perubahan pada satu waktu, selalu bisa dibatalkan.** Setiap perangkat dan fitur dinyalakan live satu per satu, diuji dengan
  satu pelanggan/ONU percobaan, dan punya cara mematikan cepat (bagian 9 dan 10).
- **Aman secara bawaan.** Semua aksi router dan OLT berstatus dry-run, WhatsApp manual, isolir manual, poller NOC mati.
  Yang diaktifkan saat cutover hanya yang sudah diuji dan disetujui pemilik.
- **Tidak ada langkah `--apply` tanpa persetujuan pemilik.** Setiap titik persetujuan ditandai **[OK PEMILIK]**.
- **Uang tidak pernah "dibetulkan" dengan menghapus.** Pembayaran dibatalkan (void) lalu dicatat ulang; kas dikoreksi dengan baris pembalik.
- **Pemulihan sudah dilatih sebelum hari H.** Latihan restore pertama dilakukan **manual di server produksi selama parallel run
  (H-14 sampai H-7)** oleh pelaksana teknis dengan **pemilik hadir** ([backup-restore.md](backup-restore.md) bagian 3), lalu bulanan.
  Target yang disetujui pemilik: **RTO di bawah 1 jam, RPO maksimal 24 jam**.
- **Pelanggan di jaringan nyata tidak boleh terganggu.** Isolir/buka isolir/sinkron secret PPPoE hanya setelah router/OLT dinyatakan siap, dan
  dimulai dari satu pelanggan percobaan yang sudah diberi tahu.

| Peran | Tugas saat cutover | Nama |
|---|---|---|
| Pemilik (owner) | Memberi semua **[OK PEMILIK]**, menyalakan mode live, memutuskan rollback | |
| Pelaksana teknis | Menjalankan perintah server dan migrasi, mengambil backup, memimpin latihan restore (pemilik mendampingi) | |
| Admin/CS | Verifikasi data, menangani pelanggan dan tiket, menjaga sheet tetap beku | |
| Kasir | Berhenti mengisi sheet; mencatat pembayaran di ERP setelah go-live | |
| NOC | Uji router/OLT live, memantau alarm | |
| Teknisi | Memakai Aplikasi Teknisi (HP) | |

## 2. Prasyarat sebelum go-live

Semua harus tercentang. Halaman **Kesiapan Go-Live** (menu Sistem) memeriksa sebagian besarnya secara otomatis dan menautkan ke halaman
perbaikan; item mode live router/OLT memang baru menjadi "Siap" pada langkah bagian 9.

### 2.1 Dari ROADMAP ("Prasyarat sebelum go-live")

- [ ] **`./infra/prod.sh preflight` tanpa satu pun GAGAL** (keputusan #144), dijalankan lagi pada H-1 dan pagi H0; tiap PERINGATAN dibaca satu per satu
  dan diputuskan (diperbaiki atau dicatat sebagai diterima). Aturan yang sama berlaku sebelum **setiap update besar** setelah go-live
  ([deploy.md](deploy.md) bagian 8). Hasil keluarannya dicatat di lembar cutover: GAGAL ___ / PERINGATAN ___ (diputuskan: ___)
- [ ] **Isian saat deploy** lengkap ([deploy.md](deploy.md) bagian 4, "Isian saat deploy"): `VALKEY_PASSWORD`, IP NPM, IP Cloudflare + `real_ip_header` di NPM,
  80/443 hanya dari Cloudflare, jaringan listener isolir, `WAHA_IMAGE` versi + digest, `ACS_CWMP_BIND`
- [ ] Postgres, Valkey, dan WAHA berjalan dengan pengerasan produksi (`read_only`, `cap_drop: ALL`) dan Valkey berpassword: sudah ada di compose; cukup `up -d` tanpa mengubahnya
- [ ] **Latihan restore pertama di server produksi** selesai dan lulus pada H-14 s.d. H-7 (pelaksana teknis, pemilik hadir; RTO terukur di bawah 1 jam), hasilnya dicatat di
  [backup-restore.md](backup-restore.md) bagian 5
- [ ] CI lulus (semua pemeriksaan, termasuk E2E) untuk commit yang dipasang di server ([deploy.md](deploy.md) bagian 8)
- [ ] GenieACS: image dibangun lokal dan **diarsipkan ke NAS** (`./infra/prod.sh acs-image-archive`); port 7547 dibatasi ke rentang ONT; uji dengan **satu ONT kantor** ([genieacs.md](genieacs.md))
- [ ] Sertifikat `api-ssl` dan akun API khusus ERP di router MikroTik siap; port 8729 dari server ERP terjangkau ([mikrotik.md](mikrotik.md) bagian 3)
- [ ] Sidik jari sertifikat router dicatat di ERP (Router MikroTik); mode live baru dinyalakan pemilik di bagian 9
- [ ] Profil **ISOLIR** ada di router dan akan diuji dengan satu pelanggan percobaan (bagian 9.1)
- [ ] Alamat IP Nginx Proxy Manager diisi di `.env.production` (`TRUSTED_PROXY`, `NPM_IP`, `NPM_BIND`) ([deploy.md](deploy.md) bagian 6)
- [ ] Tujuan backup NAS diisi di `backup.env`, backup pertama dan **uji restore** berhasil ([deploy.md](deploy.md) bagian 9)
- [ ] Salinan `.env.production` dan kunci enkripsi (`OMVI_ENCRYPTION_KEY`) tersimpan aman di NAS **dan** di password manager pemilik
- [ ] Nomor WhatsApp admin dan chat ID grup NOC (serta grup teknisi) diisi
- [ ] Nominal fee PSB/AE dan cashback diisi di Pengaturan (atau sengaja 0)
- [ ] OID SNMP ZTE diverifikasi NOC sebelum poller diaktifkan ([noc-verifikasi-snmp.md](noc-verifikasi-snmp.md))
- [ ] Server Ubuntu, hardening, dan seed produksi dijalankan sesuai [deploy.md](deploy.md)

### 2.2 Dari parallel run ([parallel-run.md](parallel-run.md), daftar periksa cutover)

- [ ] Satu siklus tagihan penuh berjalan berdampingan (jatuh tempo, reminder, isolir, pembayaran, semuanya terjadi minimal sekali)
- [ ] Laporan mingguan terakhir: selisih pembayaran dan kas nol, atau semuanya dijelaskan dan disetujui pemilik
- [ ] Selisih status dan jatuh tempo pelanggan nol atau hanya yang disengaja (isolir manual/ditunda) dan tercatat
- [ ] Stok barang dan ONT cocok dengan hitung fisik gudang
- [ ] Total kas per akun cocok dengan saldo nyata (rekening koran, uang tunai)
- [ ] Semua pegawai yang mencatat sudah memakai ERP (kasir, admin, teknisi, NOC)
- [ ] Pemilik menyetujui tanggal cutover secara tertulis (tanggal: ____________)

### 2.3 Dari UAT dan keputusan pemilik

- [ ] Seluruh [UAT](uat/README.md) per peran selesai; setiap uji gagal punya solusi yang disepakati
- [ ] Pertanyaan terbuka di ROADMAP ("Butuh keputusan Anda") yang menyangkut cutover sudah dijawab: #37 (apply `payments`/`cash`/`stock`),
  #38 (poller NOC), #42 (nomor WhatsApp admin), #44 (IP NPM), #46 (NAS), #47 (grup NOC)
- [ ] Pesan ke teknisi dan pelanggan sudah disiapkan (bagian 11)
- [ ] Orang yang siaga: pemilik, pelaksana teknis, dan NOC dapat dihubungi selama 48 jam pertama

## 3. Jadwal

Pilih hari dengan transaksi paling sepi (mis. awal pekan, bukan tanggal penagihan terpadat). Contoh untuk go-live hari Senin:

| Waktu | Kegiatan | Bagian |
|---|---|---|
| H-14 s.d. H-7 | UAT per peran, parallel run mingguan terakhir, **latihan restore pertama di server produksi** (pelaksana teknis + pemilik hadir, target RTO < 1 jam, RPO <= 24 jam; selanjutnya bulanan), preflight tanpa GAGAL | 2, UAT, [backup-restore.md](backup-restore.md) |
| H-3 | Pemberitahuan ke teknisi dan kasir (jadwal pembekuan); **latihan migrasi**: simulasi di menu Impor Data pada database yang sudah ada (jalur web), dan bila jalur CLI dipakai, latihan lewat socat + terowongan SSH (keputusan #149) dengan dry-run di salinan database | 7, 11 |
| H-1 sore | Pembekuan spreadsheet (read-only) setelah entri terakhir; export akhir; backup penuh | 4, 5, 6 |
| H0 pagi | Migrasi berurutan (dry-run, **[OK PEMILIK]**, apply), verifikasi compare | 7, 8 |
| H0 siang | Mode live satu per satu: router, OLT, WhatsApp | 9 |
| H0 sore | Kasir mulai mencatat di ERP; pesan ke teknisi dan pelanggan | 11 |
| H0 s.d. H+7 | Pemantauan harian dan mingguan | 12 |

## 4. Membekukan spreadsheet

Tujuannya: tidak ada pembayaran, pelanggan, atau stok yang berubah di sheet setelah export akhir diambil.

1. Umumkan kepada kasir, admin, dan teknisi waktu pembekuan (mis. H-1 pukul 17:00). Setelah itu **tidak ada yang mengetik di sheet**.
2. Pada waktunya, ubah izin semua workbook (DATABASE ALL, DAS INPUT PELANGGAN, LOG UANG WIFI, STOCK BARANG) menjadi **hanya lihat**
   untuk semua orang kecuali pemilik. Catat jam pembekuan: ____________.
3. Transaksi yang terjadi antara pembekuan dan go-live (mis. pembayaran sore hari) dicatat di **kertas/nota** dengan nomor urut
   (nama pelanggan, ID, nominal, metode, jam), lalu dimasukkan ke ERP oleh kasir pada hari H0 setelah migrasi selesai. Jangan menunda
   migrasi demi menunggu transaksi ini.
4. Jangan menghapus atau memindahkan workbook. Setelah go-live sheet tetap disimpan read-only sebagai rujukan (bagian 13).

## 5. Export akhir

1. Dari Google Sheets: **File > Unduh > Microsoft Excel (.xlsx)** untuk tiap workbook yang dipakai migrasi. Nama berkas bebas; skrip mengenali
   workbook dari nama tab ([migrasi.md](migrasi.md)).
2. Simpan hanya di folder `data/sheets/` di mesin pelaksana (folder ini di-ignore git; **jangan** di repo, email, atau chat).
   Bila export lama ada, pindahkan ke `data/sheets-sebelumnya/` (jangan ditimpa diam-diam). Jalur web (bagian 7.1) mengunggah berkas dari folder itu lewat browser;
   berkasnya hanya ada di memori server selama sesi impor dan tidak ditulis ke disk server.
3. Catat nama berkas, ukuran, dan waktu unduh di lembar cutover. Hitung sidik jari agar bisa dibuktikan bahwa export tidak berubah:

   ```bash
   cd data/sheets && sha256sum *.xlsx > ../sheets-export.sha256   # simpan hasilnya di luar repo
   ```
4. Simpan **satu salinan arsip** export akhir di NAS (folder terbatas pemilik) sebagai bukti kondisi saat cutover.

## 6. Backup sebelum migrasi

Lakukan **setelah** pembekuan dan **sebelum** perintah `--apply` pertama; ini titik kembali jika migrasi bermasalah.

```bash
# di server ERP
sudo systemctl start omvi-backup
journalctl -u omvi-backup -n 50          # harus "ok"; cek juga menu Status Server di aplikasi
sudo /opt/omvi/infra/backup/restore-test.sh   # uji restore ke container sementara (tidak menyentuh produksi)
```

- Pastikan **Status Server** menampilkan kartu **Backup malam ke NAS** dengan status **Berhasil** (sukses terakhir dalam beberapa menit terakhir) dan baris **.env.production ikut dibackup: Ya**.
- Catat ID snapshot: ____________ (dipakai pada rollback tingkat D, bagian 10).
- Bila cadangan ke NAS belum aktif, titik kembali satu-satunya adalah cadangan manual `pg_dump` (perintahnya di bagian 7.1). Simpan berkasnya di luar server,
  catat siapa yang membuat dan jam berapa (isi **Catatan cadangan** di dialog impor), dan jangan melanjutkan tanpa itu.

## 7. Urutan migrasi dan titik persetujuan

Ada dua jalur untuk langkah yang sama, memakai pustaka yang sama ([migrasi.md](migrasi.md)), dan hasilnya identik per langkah:

- **Jalur utama: menu Impor Data di web** (bagian 7.1). Pelaksana mengunggah export dari browser: tanpa terowongan SSH, tanpa `DATABASE_URL` atau kunci
  enkripsi di mesin pelaksana. Setiap penyimpanan didahului simulasi dan dijaga pagar per tingkat (kunci 4 jam, frasa, catatan cadangan, login baru).
- **Jalur CLI** (bagian 7.2), sebagai alternatif: bila jumlah baris melebihi batas web (kode `too_many_rows`), bila perlu mode timpa untuk langkah yang
  tidak menawarkannya lewat web (pelanggan, pembayaran, kas, stok, work order), atau bila web tidak bisa dipakai. Dilatih pada H-3 seperti biasa.

Titik persetujuan pemilik di tabel bagian 7.3 berlaku sama untuk kedua jalur. Pilih satu jalur per langkah dan catat di lembar cutover jalur mana yang dipakai.

### 7.1 Lewat web (menu Impor Data)

Prasyarat: pelaksana masuk sebagai **owner** dengan login yang masih baru (kurang dari 8 jam; membuka kunci penyimpanan, langkah 5 sampai 7, dan mode timpa hanya bisa dilakukan owner dengan login baru; masuk lagi membuang berkas yang sudah diunggah, jadi masuk dulu baru unggah),
export akhir (bagian 5) ada di mesin yang menjalankan browser, dan cadangan bagian 6 selesai. Selama cadangan malam ke NAS belum aktif, cadangan itu
dibuat manual di server dan disimpan di luar server (jangan di folder repo):

```bash
# di server ERP, dari folder aplikasi; hasilnya berkas .dump format custom (pulihkan dengan deploy.md bagian 9)
./infra/prod.sh exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > omvi-sebelum-impor-$(date +%Y%m%d-%H%M).dump
```

Urutannya:

1. **Isi dulu Pengaturan > Password PPPoE** dengan nilai yang SAMA persis dengan password PPPoE lama bersama (keputusan #40a). Di jalur web, langkah Pelanggan
   membuat layanan dengan salinan terenkripsi password itu, jadi urutannya **terbalik** dari jalur CLI (bagian 7.3, catatan penting): isi dulu, baru simpan Pelanggan.
   Bila masih kosong, simulasi Pelanggan tidak bisa disimpan dan halaman menampilkan tautan **Buka Pengaturan**.
2. Buka **Sistem > Impor Data**, pilih berkas export (boleh beberapa sekaligus), dan pastikan tiap berkas tertulis "Dikenali sebagai ..." sesuai isinya.
3. Jalankan langkah 1 sampai 7 berurutan seperti tabel di bagian 7.3, tetapi dengan tombol **Simulasikan ...** sebagai pengganti dry-run dan **Simpan** (di bawah hasil
   simulasi) sebagai pengganti `--apply`. Penyimpanan hanya aktif sesudah owner **membuka kunci penyimpanan** (menutup sendiri setelah 4 jam; tutup lagi begitu selesai).
   Cara membaca hasil dan arti pesan: [migrasi.md, Prosedur di halaman](migrasi.md#prosedur-di-halaman).
4. Titik persetujuan sama dengan bagian 7.3: simulasi dibaca bersama pemilik, **[OK PEMILIK]** dicentang di [cutover-checklist.md](cutover-checklist.md) (tertulis untuk langkah 5 sampai 7),
   baru Simpan. Dialog langkah keuangan meminta frasa dengan jumlah baris dan catatan cadangan: **catatan itu hanya pengakuan**, halaman tidak bisa memeriksa
   bahwa cadangannya benar ada. Bila jawaban penyimpanan tidak sampai ke layar, jangan menekan Simpan lagi; halaman memeriksa status server dan melaporkan hasil sebenarnya.
5. Setelah langkah terakhir: jalankan **Bandingkan dengan database** (bagian 8), tekan **Hapus semua berkas**, dan tutup kunci penyimpanan.

### 7.2 Lewat CLI: menyambungkan ke database produksi

Skrip `scripts/migrate-sheets` ada di repo (bukan di image produksi), jadi dijalankan dari checkout repo di mesin pelaksana dengan
`DATABASE_URL` yang menunjuk ke database ERP **tujuan**. Detail setiap perintah, aturan pencocokan, dan laporan: [migrasi.md](migrasi.md).
Setiap perintah **dry-run** kecuali diberi `--apply`; `--apply` memakai satu transaksi (ada error = tidak ada yang tersimpan) dan aman diulang.

Database produksi tidak dipublikasikan ke host (jaringan `data` internal). Cara yang dipakai (keputusan #149): satu container penerus **socat**
di loopback server + **terowongan SSH** dari mesin pelaksana (hapus setelah selesai). Cara ini **dilatih pada H-3** (bagian 3), pada salinan
database, sebelum dipakai di hari H0; catat di lembar cutover bahwa latihan H-3 berhasil. Pengerasan Postgres (`read_only`, `cap_drop: ALL`)
tidak memengaruhi cara ini karena container penerus berdiri sendiri dan hanya menyambung ke port 5432:

```bash
# di server ERP: container penerus, hanya bisa dicapai lewat loopback server
docker create --name omvi-db-tunnel -p 127.0.0.1:5442:5432 alpine/socat tcp-listen:5432,fork,reuseaddr tcp-connect:postgres:5432
docker network connect omvi-prod_data omvi-db-tunnel
docker start omvi-db-tunnel

# di mesin pelaksana: terowongan SSH, lalu jalankan migrasi dari checkout repo
ssh -N -L 5442:127.0.0.1:5442 deploy@erp-server.example.com
```

Di terminal lain (mesin pelaksana, dari akar repo), set variabel **tanpa menyimpannya ke berkas** (kata sandi dari password manager):

```bash
read -rs PGPASS && export DATABASE_URL="postgres://omvi:${PGPASS}@127.0.0.1:5442/omvi"; unset PGPASS
read -rs OMVI_ENCRYPTION_KEY && export OMVI_ENCRYPTION_KEY     # SAMA dengan .env.production server (untuk perintah customers dan stock)
read -rs LEGACY_PPPOE_PASSWORD && export LEGACY_PPPOE_PASSWORD # password PPPoE lama bersama; hanya untuk perintah customers
```

Sesudah selesai: `unset DATABASE_URL OMVI_ENCRYPTION_KEY LEGACY_PPPOE_PASSWORD`, tutup terowongan SSH, dan di server
`docker rm -f omvi-db-tunnel`.

> Jika terowongan seperti ini tidak diinginkan, alternatifnya menjalankan migrasi di salinan database hasil restore, lalu mengganti
> database produksi dengan salinan itu lewat prosedur restore ([deploy.md](deploy.md) bagian 9). Itu lebih berisiko bila ERP sudah dipakai.

### 7.3 Tabel langkah

Jalankan berurutan; jangan lanjut bila langkah sebelumnya error atau laporan masih memuat peringatan yang belum dipahami.
Kolom perintah memakai CLI; di web, nama langkahnya sama (Topologi, Pelanggan, Lead, Work Order, Pembayaran, Kas, Stok).
Laporan CLI ditulis ke `data/reports/` (di-ignore git; berisi alamat sel dan ID, bukan data pribadi); laporan web diunduh dari hasil simulasi atau penyimpanan.

| # | Perintah (dry-run lalu apply) | Syarat | Titik persetujuan |
|---|---|---|---|
| 1 | `corepack pnpm migrate:sheets topology` -> `... topology --apply` | Folder `data/sheets/` terisi | **[OK PEMILIK]** setelah membaca laporan dry-run |
| 2 | `corepack pnpm migrate:sheets customers` -> `... customers --apply` | 1 selesai; `LEGACY_PPPOE_PASSWORD` dan `OMVI_ENCRYPTION_KEY` diset | **[OK PEMILIK]** |
| 3 | `corepack pnpm migrate:sheets leads` -> `... leads --apply` | 2 selesai (untuk menautkan lead ke pelanggan) | **[OK PEMILIK]** |
| 4 | `corepack pnpm migrate:sheets work-orders` -> `... work-orders --apply` | 1 selesai | **[OK PEMILIK]**; hasil kosong itu wajar bila tidak ada WO terbuka |
| 5 | `corepack pnpm migrate:sheets payments` -> `... payments --apply` | 2 selesai | **[OK PEMILIK] tertulis** (keputusan #37): mengubah angka keuangan |
| 6 | `corepack pnpm migrate:sheets cash` -> `... cash --apply` | 5 selesai | **[OK PEMILIK] tertulis** (keputusan #37) |
| 7 | `corepack pnpm migrate:sheets stock` -> `... stock --apply` | 2 selesai; `OMVI_ENCRYPTION_KEY` diset | **[OK PEMILIK] tertulis** (keputusan #37) |

Untuk setiap langkah:

1. Jalankan **dry-run** dan buka laporannya. Tidak boleh ada **error**. Peringatan harus dipahami satu per satu (alamat sel tercantum). Contoh: nominal
   teks pada buku kas, baris tanpa nama, koordinat dinormalisasi.
2. Bandingkan jumlah di laporan dengan jumlah di sheet (mis. pelanggan aktif, total pembayaran, total kas per akun). Tulis angka di lembar cutover.
3. Minta **[OK PEMILIK]** (centang di [cutover-checklist.md](cutover-checklist.md)), lalu jalankan dengan `--apply`.
4. Setelah apply, periksa angka di aplikasi: Dashboard dan **Kesiapan Go-Live > Migrasi data spreadsheet** (item terkait menjadi "Siap").
5. Jangan memakai `--update` kecuali Anda tahu data ERP belum diubah staf dan nilai sheet-lah yang benar; `--update` menimpa data yang sudah ada.

Catatan penting:

- Langkah 1 dan 2 sebelumnya sudah diterapkan ke database lokal/pengembangan, bukan ke produksi. Database produksi mulai kosong (hanya seed).
- Password PPPoE hasil migrasi memakai password lama bersama. Keputusan pemilik #40: password itu **tetap dipakai oleh semua
  pelanggan, termasuk pemasangan baru**; tidak ada rotasi (tombol "Buat ulang password" dan rotasi ONU/router dinonaktifkan di mode bersama).
  **Jalur CLI:** password dibaca dari `LEGACY_PPPOE_PASSWORD`; setelah langkah 2 (customers --apply), owner/super admin mengisi **Pengaturan > Password PPPoE**
  dengan nilai yang SAMA persis. **Jalur web:** tidak ada variabel lingkungan; langkah Pelanggan membaca **Pengaturan > Password PPPoE** itu sendiri, jadi
  isi lebih dulu sebelum menyimpan Pelanggan (bagian 7.1, langkah 1). Di kedua jalur, Kesiapan Go-Live memberi peringatan bila ada layanan aktif yang password
  tersimpannya berbeda. Pasang `only-one=yes` di semua profil PPP MikroTik ([mikrotik.md](mikrotik.md) bagian 3.3).
- Migrasi tidak mengirim pesan WhatsApp dan tidak menyentuh router/OLT.
- Bila `--apply` gagal: tidak ada yang tersimpan (satu transaksi). Perbaiki sumber masalah, jalankan dry-run lagi. Bila ragu, pulihkan dari backup bagian 6.

## 8. Verifikasi dengan compare

Bandingkan export akhir dengan isi ERP (hanya baca; tidak menulis ke database):

```bash
corepack pnpm migrate:sheets compare --strict                              # periode 7 hari terakhir sampai hari ini
corepack pnpm migrate:sheets compare --from 2026-01-01 --to 2026-12-31 --strict   # seluruh periode yang dimigrasi (ganti tanggal)
```

Hasilnya `data/reports/perbandingan-parallel-run-<waktu>.md`. Kode keluar 2 berarti ada selisih (`--strict`).

Lewat web: bagian **Bandingkan dengan database** di halaman **Sistem > Impor Data** (unggah export akhir, isi Dari, Sampai, dan Tanggal acuan bila perlu;
kosong berarti 7 hari terakhir sampai hari ini). Bagian ini hanya membaca dan tidak butuh kunci penyimpanan. Hasilnya tabel selisih di halaman dan laporan `.md`
yang bisa diunduh; web tidak punya opsi `--strict`, jadi lulus atau tidaknya dinilai dari angka selisih terhadap kriteria di bawah.

Kriteria lulus (semuanya):

- [ ] Pembayaran: nol selisih "hanya di sheet", "hanya di ERP", dan "nominal beda", atau semuanya dijelaskan (lihat tabel di [parallel-run.md](parallel-run.md))
- [ ] Kas per akun: total masuk dan keluar sama; saldo ERP sama dengan saldo nyata (rekening koran, hitung uang tunai)
- [ ] Pelanggan: jumlah dan status sama (isolir manual/ditunda boleh berbeda dan harus tercatat)
- [ ] Stok barang dan ONT sama dengan hitung fisik gudang
- [ ] Bandingkan 5 pelanggan acak langsung: nama, paket, jatuh tempo, ODP/port, dan SN ONT sesuai sheet dan lapangan
- [ ] **Kesiapan Go-Live** menunjukkan semua item "Migrasi data spreadsheet" wajib berstatus Siap
- [ ] Pemilik menandatangani hasil verifikasi

Jika ada selisih yang tidak bisa dijelaskan: **hentikan cutover** (tetap di sheet), perbaiki, ulangi dari langkah terkait. Jangan melanjutkan ke bagian 9.

## 9. Menyalakan mode live satu per satu

Aturan: hanya satu perangkat atau fitur dinyalakan pada satu waktu; sesudah tiap langkah tunggu hasil, tulis jamnya, dan lanjutkan hanya bila bersih.
Menyalakan mode live adalah wewenang **owner/super admin** dan semuanya tercatat di audit log. **Kill switch** global selalu ada (bagian 10.1).

### 9.1 Router MikroTik (satu router, satu pelanggan percobaan)

Prasyarat dan penjelasan lengkap: [mikrotik.md](mikrotik.md) bagian 3 sampai 7.

1. Di **Router MikroTik**: router terdaftar dengan TLS (`api-ssl`), sidik jari dipin, kredensial akun API khusus terisi; klik **Tes koneksi** (hanya baca).
2. Buka **Rekonsiliasi MikroTik**: hasil migrasi akan tampil sebagai *Secret belum dikelola ERP*. Itu wajar.
3. Pilih **satu pelanggan percobaan** (karyawan atau pelanggan yang sudah setuju, jaringan nyata). Coba **Adopsi** secretnya hanya untuk melihat
   pratinjau selisihnya (penanda `omvi:<ID>` di komentar; komentar lama dipertahankan). Selama dry-run adopsi **hanya disimulasikan**: router tidak berubah dan
   secret belum benar-benar ditandai. Adopsi yang sungguhan dilakukan di langkah 6 setelah mode live menyala.
4. Uji **dry-run** dulu: pada profil pelanggan, **Isolir sekarang**. Periksa pratinjau perintah: hanya `/ppp/secret/set` dan `/ppp/active/remove` untuk username itu.
5. Pastikan profil **ISOLIR** ada di router dan alurnya sudah diuji (halaman isolir: [halaman-isolir.md](halaman-isolir.md)).
6. Owner menyalakan **mode live** pada router itu (Router MikroTik > ubah), lalu mematikan **dry-run** di Pengaturan > MikroTik (aksi) (catatan audit
   `router.live_enabled` dan `mikrotik.dry_run_disabled`). Batas tulis ke router (bawaan 60 perintah per menit) bisa diatur di kartu yang sama (10 sampai 600);
   perubahan berlaku di job berikutnya tanpa restart worker.
   **Setelah live menyala, adopsi ulang secret pelanggan percobaan** di Rekonsiliasi MikroTik: adopsi saat dry-run hanya simulasi, jadi penanda `omvi:<ID>`
   baru benar-benar tertulis di router pada langkah ini. Adopsi tetap satu per satu; periksa selisih di dialog sebelum menyetujui.
7. Pada pelanggan percobaan (yang secretnya sudah diadopsi di langkah 6): **Isolir sekarang**. Verifikasi di router (Winbox/WebFig): profil secret berganti ke `ISOLIR`, sesi lama terputus, sesi baru
   mendapat halaman isolir. Lalu **Buka isolir**: profil kembali ke profil paket, internet pulih. Riwayat isolir di ERP mencatat hasil `ok`.
8. Bila hasil sesuai, ulangi untuk router berikutnya (bila ada). Item "Profil isolir terverifikasi di router" di Kesiapan Go-Live menjadi Siap.
9. **Berhenti** dan matikan lagi dry-run (Pengaturan) bila ada hasil yang tidak sesuai (profil salah, sesi tidak putus, secret ganda, pelanggan lain terdampak).

### 9.2 OLT ZTE (satu OLT, satu ONU percobaan)

1. Verifikasi OID SNMP ([noc-verifikasi-snmp.md](noc-verifikasi-snmp.md)): `./infra/prod.sh run --rm --no-deps poller node /app/apps/poller/dist/verify-snmp.mjs --olt <nama>`
   (hanya membaca). Setelah cocok, tandai profil `verified` lewat `PUT /api/settings/noc_snmp_profile` seperti panduannya.
2. Nyalakan poller NOC (Pengaturan > Poller NOC) dan pantau halaman **NOC** selama beberapa jam: status ONU dan redaman masuk akal dibanding kenyataan.
   Status "Poller NOC nonaktif" hilang. Poller hanya membaca.
3. Ujilah provisioning di **dry-run** (Provisioning ONU): pratinjau perintah harus sesuai template, tanpa perintah terlarang, dan diakhiri `write`.
4. Pilih **satu ONU percobaan** (ONU stok baru, bukan pelanggan hidup) dan satu WO PSB percobaan.
5. Owner menyalakan **Aktifkan live** pada OLT itu dan mematikan dry-run **ZTE** di Pengaturan > OLT ZTE. Hanya ada **satu saklar dry-run global untuk OLT**
   (`zte.dryRun`); kartu Provisioning ONU tidak lagi punya mode uji sendiri. Aksi tulis ke OLT berjalan live hanya bila dry-run ZTE mati **dan** OLT itu
   sendiri diaktifkan live. Nilai lama `provisioning.dryRun` yang mungkin masih tersimpan diabaikan.
6. Jalankan provisioning pada ONU percobaan. Setelah selesai: periksa di OLT (CLI, hanya baca) bahwa ONU terdaftar di port yang benar dengan profil VLAN/TCONT
   yang benar, konfigurasi tersimpan (`write`), dan di ERP aksi berstatus sukses dengan verifikasi baca-ulang.
7. Bila sesuai, matikan **hanya** bila ada masalah (kembali ke dry-run). Selebihnya biarkan live untuk PSB berikutnya, dan awasi PSB nyata pertama bersama teknisi.
8. Jangan mengubah password PPPoE bersama di hari cutover (perangkat pelanggan memakai password lama; perubahan hanya berlaku untuk layanan baru).

### 9.3 WhatsApp (WAHA)

Panduan pasang WAHA: [deploy.md](deploy.md) bagian 7. Keputusan pemilik (#148): kirim otomatis **menyala sejak H0 untuk semua template**, tidak lagi bertahap.
Selama parallel run kirim otomatis tetap mati (pesan menunggu sebagai **Ditahan** atau manual). Balasan otomatis kata kunci Inbox tetap **MATI** (#117).

1. Pindai QR dengan HP nomor perusahaan (dashboard sementara lewat terowongan SSH), kirim satu pesan percobaan ke **nomor pemilik sendiri** dari halaman Pesan WhatsApp.
2. Pastikan webhook bekerja (status terkirim/dibaca masuk) dan **Kesiapan Go-Live** menandai pesan terkirim (bukti satu pesan berhasil; sesi WAHA tidak dicek, #147).
3. Template `ALARM_NOC` hanya bisa otomatis: chat ID grup NOC dipilih dari daftar grup WAHA (#47/#116) dan diuji dengan satu pesan percobaan ke grup.
4. **H0, setelah pesan percobaan ke nomor uji berhasil:** owner menyalakan **Aktifkan kirim otomatis** di Pengaturan > WhatsApp (WAHA). Semua template yang bermode otomatis
   (`KONFIRMASI_BAYAR`, `AKTIVASI`, `REMINDER_H2`, `REMINDER_H1`, `REMINDER_H0`, `ISOLIR`, `WO_*`, `TIKET_*`, `ALARM_NOC`) langsung terkirim sesuai jeda acak dan batas harian.
   Template yang di **Template Pesan** diatur manual tetap manual.
5. **Pesan Ditahan yang basi dibatalkan otomatis, bukan terkirim** (#78/#85). Saat kirim otomatis berubah dari mati ke nyala, ERP membatalkan di transaksi yang sama:
   - pesan Ditahan yang menunggu lebih dari 24 jam;
   - reminder yang layanannya sudah dibayar melewati jatuh tempo pesan;
   - pesan `ISOLIR` yang layanannya sudah tidak terisolir.

   Alasannya tercatat "basi saat kirim otomatis dinyalakan" dan jumlahnya tampil sebagai pemberitahuan setelah menyimpan serta di audit log (`message.cancel_stale`). Pesan lain
   yang masih segar dilepas worker seperti biasa. Worker juga tidak pernah mengirim otomatis pesan yang jadwal kirimnya lebih dari 24 jam lalu: pesan itu tetap Ditahan dan
   admin memilih kirim manual atau batalkan.
6. Awasi 2 jam pertama: halaman Pesan WhatsApp (status Terkirim/Gagal), jeda antar pesan, dan balasan pelanggan. Bila ada yang janggal, matikan kembali **Aktifkan kirim otomatis**
   (pesan baru kembali Ditahan; tidak ada yang hilang).
7. Batas harian dan jeda dijaga konservatif; jangan menaikkannya untuk mengejar antrean (risiko nomor diblokir WhatsApp). Isolir **otomatis** (router) tetap menunggu satu siklus tagihan, lihat 9.4.

### 9.4 Isolir otomatis (terakhir, bila pemilik memutuskan)

Isolir **manual** adalah keputusan pemilik dan tetap berlaku di hari cutover. Isolir otomatis hanya dipertimbangkan setelah **satu siklus tagihan** berjalan
mulus dengan router live:

1. Di **Penagihan** tinjau **Kandidat isolir** setiap hari selama satu siklus: daftar harus sesuai kenyataan (pelanggan menunggak, bukan yang sudah bayar atau FASUM).
2. Pemilik memutuskan `graceDays` (toleransi) dan `runAt` di Pengaturan > Isolir, lalu mode **otomatis**. Reminder H-2/H-1 harus sudah berjalan lebih dulu.
3. Hari pertama otomatis: awasi hasil job (Penagihan > **Riwayat job**) dan beberapa pelanggan pertama di router. Gunakan **Tunda isolir** untuk pengecualian.
4. Kembali ke manual kapan saja dengan mengubah mode (tidak ada yang hilang).

### 9.5 Fitur opsional (setelah minggu pertama)

Payment gateway, portal pelanggan, GenieACS, voucher hotspot, dan balasan otomatis inbox bukan syarat go-live. Aktifkan satu per satu hanya setelah
minggu pertama stabil dan kuncinya siap; masing-masing punya panduan sendiri ([payment-gateway.md](payment-gateway.md), [portal-pelanggan.md](portal-pelanggan.md),
[genieacs.md](genieacs.md), [hotspot-voucher.md](hotspot-voucher.md), [kotak-masuk-wa.md](kotak-masuk-wa.md)).

## 10. Rencana rollback

Prinsip: **mulai dari yang paling kecil**. Pemilik memutuskan; keputusan dicatat dengan jam dan alasan.

### 10.1 Tingkat A: matikan fitur (detik sampai menit, tanpa kehilangan data)

| Masalah | Tindakan | Efek |
|---|---|---|
| Aksi router salah/berbahaya | Pengaturan > MikroTik (aksi jaringan): nyalakan lagi **dry-run** (kill switch global); matikan mode live router | Job yang antre langsung berjalan sebagai dry-run |
| Aksi OLT salah | Pengaturan > OLT ZTE: nyalakan lagi **dry-run**; Provisioning ONU > **Matikan live** | Perintah tulis berhenti; scan/baca tetap jalan |
| Pesan WhatsApp salah kirim | Pengaturan > WhatsApp (WAHA): matikan kirim otomatis; pesan antre tertahan | Staf mengirim manual |
| Isolir otomatis salah | Pengaturan > Isolir: mode **manual**; buka isolir yang salah dengan **Buka isolir** | Job harian hanya menghitung kandidat |
| Poller membebani perangkat | Pengaturan > Poller NOC: nonaktifkan | Pemantauan berhenti, tidak ada dampak ke pelanggan |
| Gateway salah | Pengaturan > Payment gateway: penyedia **Tidak ada** | Checkout online berhenti |
| Pelanggan salah isolir | Profil pelanggan > **Buka isolir** (atau langsung di router bila ERP bermasalah: ubah profil secret kembali ke profil paket) | Internet pulih; catat di ERP kemudian |

### 10.2 Tingkat B: kembali bekerja di spreadsheet (jam; selama minggu pertama)

Syarat: ERP tidak bisa dipakai (galat berkelanjutan) **atau** data keuangan diragukan.

1. Pemilik mengumumkan: kasir kembali mencatat di sheet. Buka kembali izin edit sheet (yang dibekukan di bagian 4 tetap utuh sebagai titik awal).
2. Pembayaran yang sudah masuk ERP sejak go-live didaftar (Kasir > **Riwayat pembayaran** > ekspor) dan disalin ke sheet agar sheet lengkap.
3. ERP tetap hidup tanpa kasir mengisinya; perbaiki masalah, lalu jalankan [parallel run](parallel-run.md) lagi sebelum mencoba go-live berikutnya.
4. Jangan mengaktifkan dua pencatat untuk hal yang sama pada hari yang sama (sumber selisih terbesar).

### 10.3 Tingkat C: pulihkan data ERP dari backup (jam; hanya bila data ERP rusak)

1. Hentikan input (kasir dan admin berhenti mencatat). Catat jam terakhir data yang diyakini benar.
2. Pelaksana teknis memulihkan snapshot dari [bagian 6](#6-backup-sebelum-migrasi) atau backup malam terakhir mengikuti [deploy.md](deploy.md) bagian 9 ("Restore darurat").
   TimescaleDB wajib diapit `pre_restore`/`post_restore` seperti di panduan itu.
3. Transaksi yang terjadi setelah titik backup dimasukkan ulang dari nota/kuitansi cetak dan riwayat WhatsApp. Pembayaran **jangan** dimasukkan dua kali:
   periksa dulu apakah sudah ada (Kasir memakai kunci idempoten, tetapi pastikan manual).
4. Jalankan `migrate:sheets compare` lagi untuk memastikan hasilnya.

### 10.4 Tingkat D: kembali ke versi aplikasi sebelumnya

Migrasi database hanya maju. Untuk kembali ke versi lama: restore backup (tingkat C) lalu `git checkout <versi lama>`, `./infra/prod.sh build`, `./infra/prod.sh up -d --wait`
([deploy.md](deploy.md) bagian 8). Lakukan hanya bila perbaikan ke depan tidak mungkin.

### 10.5 Tanda bahaya yang memicu keputusan rollback

- Pelanggan yang **tidak menunggak** terisolir, atau lebih dari beberapa pelanggan kehilangan internet setelah aksi ERP.
- Pembayaran tercatat ganda, hilang, atau saldo kas di ERP tidak cocok dengan uang nyata dan tidak bisa dijelaskan dalam satu hari.
- ERP tidak dapat diakses lebih dari 30 menit pada jam kerja atau galat saat menyimpan pembayaran.
- Backup malam gagal dua kali berturut-turut.
- Pesan WhatsApp terkirim ke orang yang salah atau massal tanpa sengaja.

## 11. Pesan ke teknisi dan pelanggan

Pesan dikirim **manual** (WhatsApp tetap manual); sesuaikan nama dan alamat. Contoh isi (fiktif):

### 11.1 Teknisi (grup teknisi, H-3 dan H0)

> Halo tim teknisi. Mulai **Senin, <tanggal>** semua work order dikerjakan lewat aplikasi ERP, bukan lagi form/spreadsheet.
> 1. Buka `https://erp.example.com`, masuk dengan akun yang sudah dibagikan admin, lalu pilih **Aplikasi Teknisi (HP)** dan pasang ke layar utama.
> 2. Tugas Anda ada di **Tugas Saya**. Ketuk tugas > **Mulai dikerjakan** > **Isi hasil kerja** > **Kirim hasil**.
> 3. Foto, SN ONT, redaman, dan material wajib diisi. Tanpa sinyal pun bisa: isian tersimpan di HP dan terkirim sendiri saat ada sinyal.
> 4. Jangan keluar akun bila masih ada "Antrean" belum terkirim.
> 5. Masalah? Hubungi admin <nama/nomor> (jangan kirim data pelanggan lewat grup).
> Sheet lama sudah **dikunci**.

### 11.2 Kasir (H-3)

> Mulai **<tanggal, jam>** pembayaran dicatat di ERP (menu **Kasir**), bukan di sheet. Sheet dikunci pukul <jam> hari <tanggal>. Pembayaran di antara pembekuan dan
> go-live ditulis di nota bernomor lalu dimasukkan ke ERP hari H0. Setiap pembayaran dikunci dengan kuitansi; jangan menekan tombol bayar dua kali.

### 11.3 Pelanggan (siaran WhatsApp manual atau pengumuman, H0 sampai H+1)

> Yth. Pelanggan OMVI. Mulai <tanggal> kami memakai sistem baru untuk tagihan dan layanan. Yang berubah:
> - Pembayaran tetap lewat <kasir/transfer ke rekening yang tertera>. Anda akan menerima **kuitansi** setiap pembayaran.
> - Cek tagihan kapan saja: `https://erp.example.com/cek-tagihan` (ID pelanggan + 4 digit terakhir HP).
> - Gangguan/pertanyaan: WhatsApp admin <nomor admin>.
> Terima kasih atas kerja samanya.

Kirim dalam kelompok kecil agar WhatsApp tidak menandai nomor sebagai spam; jangan memakai kirim otomatis untuk siaran ini.

### 11.4 Pegawai lain (admin, NOC)

Sampaikan: jam siaga, cara menghubungi pelaksana teknis, dan aturan "jangan mengubah pengaturan perangkat tanpa persetujuan pemilik".

## 12. Pemantauan hari pertama dan minggu pertama

### 12.1 Hari pertama (H0), tiap 2 jam sampai malam

- [ ] **Status Server**: backup terakhir sukses; tidak ada permintaan reboot mendesak
- [ ] **Kesiapan Go-Live**: tidak ada pemeriksaan wajib yang berubah menjadi "Belum"
- [ ] **Dashboard** dan **Kasir > Setoran kasir**: jumlah pembayaran dan uang tunai sesuai nota fisik
- [ ] **Pesan WhatsApp**: antrean manual diproses, tidak ada pesan "Gagal"/"Ditahan" yang menumpuk
- [ ] **Tiket** dan **Inbox WhatsApp**: tidak ada yang menunggu > 2 jam tanpa penanggung jawab
- [ ] **Alarm** (bila poller aktif): alarm baru ditangani; tidak ada alarm palsu massal
- [ ] **Riwayat isolir** dan riwayat aksi OLT: hanya aksi yang disengaja
- [ ] Log API: tidak ada galat berulang (`./infra/prod.sh logs --tail 200 api`)
- [ ] Penutup hari: setoran kasir disamakan dengan uang fisik; backup malam berjalan pukul 02:00 dan berhasil

### 12.2 Minggu pertama (setiap hari 15 menit + rapat di H+3 dan H+7)

- [ ] Setiap pagi: `migrate:sheets compare --from <kemarin> --to <hari ini>` (selama sheet masih dipantau) dan selisih nol (atau terjelaskan)
- [ ] Saldo kas ERP vs uang/rekening nyata (setiap hari minggu ini)
- [ ] Pelanggan jatuh tempo hari ini: reminder, kandidat isolir, dan keputusan isolir manual dicatat
- [ ] Status Server: backup tiap malam sukses; uji restore mingguan (Minggu) sukses
- [ ] WO: tidak ada yang tertahan di "Menunggu validasi" lebih dari 1 hari; stok material cocok dengan gudang
- [ ] Tiket: SLA terlewati ditangani; penyebab berulang dicatat
- [ ] Keluhan dari teknisi, kasir, dan pelanggan dikumpulkan (daftar masalah dan prioritasnya)
- [ ] Password PPPoE bersama sudah diisi di Pengaturan (sama dengan password lama), tidak ada perubahan password massal, tidak ada perubahan pengaturan perangkat tanpa persetujuan pemilik
- [ ] H+3: rapat 30 menit (apa yang lancar, apa yang menghambat, keputusan WhatsApp otomatis tahap berikutnya)
- [ ] H+7: rapat evaluasi dan keputusan: lanjut (nyalakan WhatsApp otomatis bertahap, rencana isolir otomatis), tahan, atau rollback tingkat B

## 13. Setelah go-live

1. Setelah H+7 bersih: sheet tetap **hanya-baca** dan diarsipkan (jangan dihapus; simpan minimal satu siklus tagihan sebagai bahan sengketa).
2. Hentikan `compare` harian; sisakan sebulan sekali bila perlu.
3. Rencanakan hal yang sengaja ditunda: isolir otomatis, WhatsApp otomatis penuh, fitur opsional.
4. Perbarui [ROADMAP.md](../ROADMAP.md): tandai prasyarat go-live yang selesai dan jawaban atas pertanyaan terbuka.
5. Jadwalkan latihan berkala: uji restore bulanan oleh orang berbeda, dan tinjau akun pegawai (nonaktifkan yang sudah keluar) di **Pegawai & Akses**.
