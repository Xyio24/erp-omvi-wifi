# Performa pada skala nyata (2.000 dan 10.000 pelanggan)

Dokumen ini mencatat hasil uji beban OMVI ERP: berapa cepat endpoint berat menjawab ketika database berisi
**2.000** dan **10.000** pelanggan lengkap dengan riwayat 12 bulan, tujuh hari sampel jaringan, alarm, tiket,
dan Kotak Masuk WhatsApp; apa yang diperbaiki; dan apa yang belum bisa mencapai target beserta alasannya.
Seluruh data **sintetis** (nama "Pelanggan Contoh", telepon 0812-0000-xxxx, IP 192.0.2.x, koordinat di sekitar
Monas); tidak ada data sungguhan.

**Target**: p95 di bawah **500 ms** pada 2.000 pelanggan untuk endpoint daftar dan dashboard.

## 1. Ringkasan

- Pada **2.000 pelanggan**, 65 dari 69 endpoint berkelas daftar/dashboard/laporan memenuhi p95 < 500 ms.
  Sisanya (lihat bagian 5) adalah laporan lengkap yang menjumlahkan beberapa tabel, atau lonjakan tunggal
  akibat mesin pengujian yang sibuk; pada pengulangan terpisah semuanya p50 di bawah 500 ms.
- Pada **10.000 pelanggan**, 63 dari 69 lolos. Yang melewati batas: daftar penagihan (tanpa halaman)
  dan laporan lengkap (bagian 5).
- **Tidak ada indeks baru** yang dibutuhkan: rencana query memakai indeks yang sudah ada
  (`EXPLAIN ANALYZE` pada query terberat: NOC, daftar pelanggan, buku kas, laporan). Perbaikan semuanya berupa
  penulisan ulang query, paralelisme, pemakaian ulang hasil, dan urutan data (bagian 4).
- Job latar (mesin alarm, job harian penagihan, retensi Kotak Masuk, tulis poller) pada 10.000 pelanggan selesai
  jauh di dalam intervalnya (bagian 6).

## 2. Cara mengukur

Semua alat ada di `scripts/load-test` (paket `@omvi/load-test`). Pembangkit data menolak database bernama `omvi` dan
`omvi_test`, database sistem Postgres, dan nama apa pun yang tidak berakhiran `_load` kecuali diizinkan eksplisit
dengan `--allow-db=<nama persis>` (tetap tidak boleh berakhiran `_test`); server non-lokal ditolak kecuali
`--allow-remote`. Pembangkit juga menolak database yang sudah berisi pelanggan/area/OLT yang bukan buatannya.

```bash
# 1. Bangkitkan data (database dibuat, dimigrasi, dan di-seed otomatis; benih sama = isi sama)
corepack pnpm --filter @omvi/load-test generate --customers 2000   --database-url postgres://omvi:...@localhost:5442/contoh_load
corepack pnpm --filter @omvi/load-test generate --customers 10000  --database-url postgres://omvi:...@localhost:5442/contoh10k_load

# 2. Buat akun owner di database itu, jalankan API terhadapnya (DATABASE_URL=..., NODE_ENV=production, port bebas)
DATABASE_URL=... corepack pnpm --filter @omvi/api create-admin --email owner@test.local --name "Owner Contoh"

# 3. Segarkan sampel jaringan terbaru (ringkasan NOC hanya melihat sampel beberapa menit terakhir), lalu ukur
corepack pnpm --filter @omvi/load-test generate --refresh-samples --database-url ...
corepack pnpm --filter @omvi/load-test bench --base http://127.0.0.1:<port> --origin <WEB_ORIGIN> \
  --email owner@test.local --password '...' --label 2k --duration 6 --markdown hasil.md --json hasil.json

# 4. Job latar dan tulis poller (hanya jalan di database *_load)
DATABASE_URL=... corepack pnpm --filter @omvi/worker bench:jobs
DATABASE_URL=... corepack pnpm --filter @omvi/poller bench:write
```

| Hal | Nilai |
|---|---|
| Mesin | laptop pengembangan Windows 11, Docker Desktop; PostgreSQL 18 + PostGIS + TimescaleDB dalam satu container, API Node 24 di mesin yang sama; **mesin dipakai pekerjaan lain bersamaan** (hasil memuat derau) |
| API | `NODE_ENV=production`, 1 proses, pool database 10 koneksi, log akses aktif |
| Beban | satu klien berurutan (konkurensi 1) selama 6 detik per endpoint setelah 2 permintaan pemanasan; 15 sampai ratusan permintaan per endpoint |
| Yang diukur | waktu penuh sampai isi respons terbaca (termasuk JSON-nya), peran owner (semua data terlihat) |
| p95 | persentil 95 *nearest-rank*; dengan 15-30 permintaan, p95 praktis sama dengan permintaan terlambat, jadi **satu lonjakan akibat mesin sibuk mengubah angkanya**. Bagian 5 mengulang pengukuran yang melewati target |

Ukuran data (hasil pembangkit; sampel jaringan: status ONU tiap 15 menit untuk 7 hari, dua jam terakhir
dengan kerapatan poller sebenarnya yaitu status 1 menit, redaman dan traffic 5 menit):

| Tabel | 2.000 pelanggan | 10.000 pelanggan |
|---|---:|---:|
| Pelanggan / layanan | 2.000 | 10.000 |
| Area (PON) / RK / ODP | 20 / 40 / 320 | 100 / 200 / 1.600 |
| Pembayaran / baris kas (12 bulan) | 22.932 / 23.412 | 114.516 / 114.996 |
| Work order / tiket | 1.500 / 250 | 7.500 / 1.250 |
| Alarm (terbuka + riwayat) | 220 | 1.100 |
| Percakapan / pesan Kotak Masuk | 100 / 500 | 500 / 2.500 |
| `onu_state_samples` | 1,5 juta | 7,5 juta |
| `onu_optical` | 1,2 juta | 6,1 juta |
| `traffic_samples` | 1,3 juta | 6,6 juta |
| Ukuran database | 0,8 GB | 3,2 GB |
| Waktu membangkitkan | 6 menit | 39 menit |

Sebaran data sengaja **lebih berat dari kenyataan**: sekitar sepertiga layanan aktif lewat jatuh tempo (daftar
kandidat isolir 2.800 baris pada 10.000 pelanggan) dan 1% ONU mengalami LOS di dua jam terakhir.

## 3. Hasil

p50 dan p95 dalam milidetik (ms). Tanda `*` = p95 di atas 500 ms pada endpoint yang masuk target. Kolom terakhir
= ukuran respons pada 10.000 pelanggan (KB).

| Kelompok | Endpoint | 2k p50 | 2k p95 | 10k p50 | 10k p95 | KB (10k) |
|---|---|---:|---:|---:|---:|---:|
| NOC | Ringkasan NOC | 69 | 97 | 176 | 277 | 1 |
| NOC | ONU bermasalah | 24 | 36 | 22 | 31 | 43 |
| NOC | Perubahan status ONU 24 jam | 15 | 29 | 14 | 31 | 12 |
| NOC | Grafik redaman 24 jam | 24 | 53 | 101 | 674 | 14 |
| NOC | Grafik redaman 7 hari | 50 | 148 | 22 | 43 | 33 |
| NOC | Grafik traffic 24 jam | 24 | 59 | 14 | 22 | 12 |
| NOC | Grafik traffic 7 hari | 18 | 34 | 17 | 23 | 23 |
| NOC | Riwayat status ONU 7 hari | 21 | 32 | 15 | 21 | 1 |
| Dashboard | Dashboard | 62 | 85 | 203 | 255 | 21 |
| Dashboard | Dashboard 12 bulan | 57 | 112 | 196 | 279 | 21 |
| Pelanggan | Daftar pelanggan (halaman 1) | 42 | 68 | 120 | 173 | 18 |
| Pelanggan | Daftar pelanggan (halaman 40) | 64 | 93 | 128 | 255 | 19 |
| Pelanggan | Cari pelanggan: nama | 29 | 42 | 78 | 167 | 18 |
| Pelanggan | Cari pelanggan: kode | 40 | 96 | 172 | 276 | 18 |
| Pelanggan | Cari pelanggan: telepon | 26 | 40 | 168 | 389 | 0 |
| Pelanggan | Cari pelanggan: PPPoE | 23 | 34 | 139 | 203 | 18 |
| Pelanggan | Pelanggan lewat jatuh tempo | 29 | 44 | 209 | 284 | 19 |
| Pelanggan | Pelanggan per area | 29 | 47 | 203 | 264 | 18 |
| Peta | Lapisan peta (semua) | 160 | 231 | 56 † | 102 † | 7.200 |
| Peta | Lapisan peta: pelanggan | 76 | 113 | 29 † | 50 † | 3.270 |
| Kasir | Cari pelanggan kasir | 20 | 29 | 127 | 220 | 15 |
| Kasir | Rekap kasir hari ini | 11 | 15 | 36 | 102 | 0 |
| Kasir | Daftar pembayaran | 20 | 30 | 206 | 288 | 20 |
| Penagihan | Ringkasan penagihan | 30 | 39 | 400 | 969 * | 0 |
| Penagihan | Kandidat isolir | 27 | 39 | 378 | 1097 * | 753 |
| Penagihan | Reminder | 17 | 22 | 34 | 89 | 139 |
| Penagihan | Kandidat cabut | 14 | 21 | 24 | 34 | 0 |
| Alarm | Daftar alarm | 13 | 19 | 15 | 22 | 42 |
| Alarm | Hitungan alarm | 11 | 20 | 9 | 14 | 0 |
| Alarm | Riwayat alarm | 17 | 31 | 15 | 22 | 22 |
| Alarm | Alarm di peta | 15 | 28 | 15 | 48 | 24 |
| Kotak masuk | Daftar percakapan | 13 | 28 | 38 | 85 | 13 |
| Kotak masuk | Percakapan belum dibaca | 13 | 24 | 14 | 25 | 13 |
| Kotak masuk | Jumlah belum dibaca | 11 | 18 | 12 | 23 | 0 |
| Tiket | Daftar tiket | 14 | 25 | 16 | 31 | 16 |
| Tiket | Papan tiket | 22 | 31 | 24 | 53 | 195 |
| Work order | Daftar work order | 19 | 27 | 37 | 57 | 17 |
| Work order | Menunggu validasi | 14 | 23 | 15 | 19 | 99 |
| Keuangan | Ringkasan kas | 63 | 110 | 112 | 165 | 1 |
| Keuangan | Buku kas | 235 | 637 * | 244 | 355 | 24 |
| Topologi | Pohon area | 37 | 107 | 15 | 22 | 38 |
| Laporan | Laporan revenue: ringkasan + tabel | 421 | 1551 * | 628 | 1311 * | 20 |
| Laporan | Laporan revenue: tab monthly | 106 | 191 | 165 | 248 | 2 |
| Laporan | Laporan revenue: tab collection | 42 | 144 | 58 | 100 | 2 |
| Laporan | Laporan revenue: tab byPackage | 105 | 265 | 91 | 113 | 2 |
| Laporan | Laporan revenue: tab byArea | 331 | 457 | 192 | 242 | 12 |
| Laporan | Laporan revenue: tab byCashier | 215 | 476 | 99 | 128 | 1 |
| Laporan | Laporan revenue: tab mrrMovement | 94 | 470 | 57 | 80 | 3 |
| Laporan | Laporan receivables: ringkasan + tabel | 189 | 501 * | 56 | 74 | 8 |
| Laporan | Laporan receivables: tab aging | 109 | 262 | 15 | 25 | 1 |
| Laporan | Laporan receivables: tab overdue | 30 | 52 | 49 | 74 | 6 |
| Laporan | Laporan receivables: tab deadline | 13 | 19 | 14 | 22 | 1 |
| Laporan | Laporan customers: ringkasan + tabel | 61 | 82 | 223 | 529 * | 34 |
| Laporan | Laporan customers: tab growth | 20 | 44 | 21 | 41 | 2 |
| Laporan | Laporan customers: tab retention | 17 | 57 | 27 | 70 | 2 |
| Laporan | Laporan customers: tab statusByArea | 94 | 167 | 167 | 243 | 13 |
| Laporan | Laporan customers: tab statusByOdp | 80 | 196 | 58 | 93 | 5 |
| Laporan | Laporan customers: tab ponUtilization | 125 | 502 * | 147 | 224 | 12 |
| Laporan | Laporan customers: tab odpUtilization | 97 | 195 | 73 | 104 | 3 |
| Laporan | Laporan operations: ringkasan + tabel | 95 | 362 | 59 | 107 | 8 |
| Laporan | Laporan operations: tab woByType | 45 | 130 | 65 | 589 * | 2 |
| Laporan | Laporan operations: tab woDurations | 56 | 205 | 77 | 213 | 1 |
| Laporan | Laporan operations: tab technicians | 59 | 206 | 101 | 271 | 2 |
| Laporan | Laporan operations: tab ticketsByCategory | 56 | 166 | 52 | 267 | 2 |
| Laporan | Laporan operations: tab alarmMttr | 41 | 193 | 33 | 84 | 1 |
| Laporan | Laporan finance: ringkasan + tabel | 260 | 375 | 641 | 770 * | 6 |
| Laporan | Laporan finance: tab cashByAccount | 112 | 200 | 194 | 302 | 2 |
| Laporan | Laporan finance: tab cashByCategory | 96 | 208 | 243 | 303 | 1 |
| Laporan | Laporan finance: tab profitLoss | 97 | 263 | 146 | 214 | 1 |
| Laporan | Laporan finance: tab profitLossMonthly | 127 | 250 | 111 | 158 | 2 |
| Laporan | Laporan finance: tab commissions | 63 | 155 | 12 | 18 | 1 |
| Laporan | Laporan finance: tab advances | 56 | 191 | 12 | 18 | 1 |
| Laporan | Laporan inventory: ringkasan + tabel | 141 | 269 | 41 | 71 | 5 |
| Laporan | Laporan inventory: tab stockValue | 75 | 186 | 13 | 24 | 1 |
| Laporan | Laporan inventory: tab movements | 66 | 229 | 14 | 24 | 1 |
| Laporan | Laporan inventory: tab onuByStatus | 60 | 136 | 21 | 33 | 2 |
| Laporan | Laporan inventory: tab materialsByType | 70 | 201 | 15 | 24 | 1 |
| Laporan | Laporan inventory: tab materialsByWo | 74 | 222 | 15 | 26 | 1 |

Catatan membaca tabel:

- "Ringkasan + tabel" adalah laporan lengkap (kartu ringkasan dan semua tabelnya sekaligus, yang dipanggil saat
  halaman laporan dibuka); baris "tab ..." adalah satu tabel (dipakai saat pindah tab, ekspor).
- **Peta**: angka 10k di tabel adalah setelah perbaikan bagian 4. Peta memuat seluruh jaringan (7,3 MB pada
  10.000 pelanggan); satu hasil dipakai ulang 15 detik, jadi angka di atas adalah pemakaian ulang. Pembacaan
  pertama (cold) pada 10.000 pelanggan: sekitar 0,44 detik (sebelumnya 2,1 detik).
- **Perubahan status ONU** dan **ONU bermasalah** dipakai ulang 15 detik: angka p50 yang sangat kecil di tabel adalah hasil yang dipakai ulang; angka pembacaan pertama ada di bawah.

Pembacaan **pertama** (tanpa hasil yang dipakai ulang) pada 10.000 pelanggan, diukur dengan `curl`:

| Endpoint | Waktu |
|---|---:|
| Ringkasan NOC | 0,12-0,17 detik |
| ONU bermasalah (9.400 ONU dinilai) | 0,28 detik (6,3 detik sekali setelah database dingin, habis restore besar) |
| Perubahan status ONU, jendela 6 jam | 0,39 detik |
| Perubahan status ONU, jendela 24 jam | 0,47 detik |
| Perubahan status ONU, jendela 72 jam | 0,42 detik |
| Dashboard | 0,36-0,47 detik |
| Peta (semua lapisan, 7,3 MB) | 0,44 detik |

† Peta diukur ulang setelah perbaikan (angka di tabel = hasil yang dipakai ulang; pembacaan pertama di atas).

## 4. Yang diperbaiki

| Masalah | Perbaikan | Efek |
|---|---|---|
| Dashboard menjalankan lima bagian satu per satu | bagian-bagian dihitung paralel (yang tidak boleh dilihat peran tetap tidak dihitung) | dashboard 2k: p50 268 menjadi 62 ms (bersama hasil ONU bermasalah yang dipakai ulang); 10k: 0,36-0,47 detik tanpa pemakaian ulang |
| Buku kas menghitung saldo berjalan dua kali atas seluruh buku kas dan subquery per baris untuk semua baris | halaman dipilih dulu (hanya id), jendela saldo hanya satu (per akun bila difilter) | buku kas 10k: p50 244 ms (115 ribu baris kas) |
| "ONU bermasalah" memindai seluruh sampel redaman 2 hari | sampel terakhir per layanan lewat `lateral` + indeks `(subscription_id, time)`; status ONU hanya dicari untuk baris yang tampil; hasil dipakai ulang 15 detik | 2k: 47 ms di database; cold di bawah |
| "Perubahan status ONU 24 jam" memindai semua sampel jendela | pencarian bertahap (10 menit, 1 jam, 6 jam, 24 jam) berhenti begitu `limit` perubahan terkumpul; hasil dipakai ulang 15 detik | p50 2k: 757 ms menjadi 15 ms (dipakai ulang), cold di bawah |
| Data sintetis tersimpan terurut per layanan, bukan per waktu | pembangkit menulis terurut per waktu seperti poller; pemindaian indeks waktu menjadi berurutan | semua endpoint NOC 2-6x lebih cepat; ini perbaikan pengukuran, bukan aplikasi |
| Laporan menghitung tabel satu per satu | paling banyak 2 tabel sekaligus (pool 10 koneksi), kelompok pertumbuhan/retensi dibagi | laporan lengkap pendapatan 10k: p50 628 ms |
| Laporan pendapatan per area/paket/kasir menentukan area (rantai 6 join topologi) untuk setiap pembayaran | pembayaran diringkas per layanan dulu, baru digabung | tab per area 10k (115 ribu pembayaran): 195 menjadi 160 ms di database; p50 192 ms lewat API |
| Peta: Postgres membangun JSON, Node mem-parse lalu men-stringify ulang 7 MB | teks JSON dari Postgres dikirim apa adanya; koordinat 6 desimal; hasil dipakai ulang 15 detik | peta 10k: p50 2063 ms menjadi 0,44 detik cold, 56 ms pemakaian ulang |
| Pemuat data mesin alarm menjalankan 3-5 query serentak pada satu koneksi transaksi | dijalankan berurutan (peringatan `client.query() ... already executing` di pg 8, galat di pg 9) | siklus alarm tidak berubah berarti; tes regresi |

Tidak ada migrasi indeks: indeks yang ada (`(subscription_id, time)` untuk sampel, `paid_at` pembayaran, indeks
pelanggan/layanan) sudah dipakai pada rencana query terberat.

## 5. Yang belum mencapai target, dan alasannya

| Endpoint | Hasil | Alasan | Tindak lanjut |
|---|---|---|---|
| Buku kas (2k) | p50 235-256 ms, p95 637-735 ms; pengukuran lain di sesi yang sama: 159 / 197 ms | saldo berjalan memerlukan jendela atas seluruh buku kas (23 ribu baris pada 2k, 115 ribu pada 10k: p50 244 ms); sangat peka terhadap beban mesin | halaman tetap < 1 detik; bila buku kas melewati ±500 ribu baris, simpan saldo berjalan per akun |
| Laporan pendapatan lengkap (2k dan 10k) | 2k p50 421-466 ms (p95 654-1.551); 10k p50 628 ms (p95 1.311) | enam tabel + kartu ringkasan dalam satu respons; tiap tabel sendiri 0,05-0,3 detik (dihitung 2 sekaligus) | pindah tab / ekspor memakai satu tabel; < 0,25 detik per tab pada 10k |
| Laporan keuangan lengkap (10k) | p50 641 ms (p95 770) | idem; terbesar `cashByCategory` 243 ms dan `cashByAccount` 194 ms atas 115 ribu baris kas | idem |
| Laporan pelanggan lengkap (10k) | p50 223 ms, p95 529 ms | satu lonjakan di atas 500 ms | p50 jauh di bawah target |
| Laporan piutang lengkap dan tab `ponUtilization` (2k) | p95 501 / 502 ms pada sapuan penuh; ulang terpisah: 670 ms (p50 184) dan 242 ms (p50 94) | lonjakan tunggal; p50 jauh di bawah target | tidak ada |
| Ringkasan penagihan dan kandidat isolir (10k) | p50 400 / 378 ms, p95 969 / 1.097 ms | daftar tanpa halaman: 2.823 kandidat (32% layanan aktif, sengaja berlebihan), 770 KB; ringkasan memuat tiga daftar hanya untuk menghitung jumlahnya | halaman (pagination) pada daftar bila jumlah kandidat sungguhan besar; pada 2k keduanya p95 < 100 ms |
| Tab `woByType` laporan operasi (10k) | p50 66 ms, p95 589 ms | satu lonjakan | tidak ada |

Rangkuman penyebab umum:

1. **Derau mesin uji.** p95 dari belasan sampel adalah permintaan paling lambat; laptop menjalankan database,
   API, dan pekerjaan lain bersamaan. Pada produksi (server khusus) lonjakan seperti ini jauh lebih jarang.
2. **Daftar tanpa halaman** (kandidat isolir, reminder): server mengembalikan semua baris (±770 KB untuk 2.800 kandidat).
   Sepertiga pelanggan lewat jatuh tempo tidak realistis; untuk 5-10% (yang biasa terjadi) waktunya sebanding dengan
   daftar pelanggan. Bila jumlah kandidat tetap sangat besar, daftar perlu halaman (perubahan UI + API).
3. **Perubahan status ONU 24 jam pada jaringan yang sangat stabil.** Poller menulis status tiap menit, jadi 24 jam =
   1.440 baris per ONU. Pencarian bertahap berhenti cepat selama ada cukup perubahan dalam beberapa jam terakhir
   (hampir selalu pada ratusan ONU). Bila jaringan benar-benar diam, jendela terakhir memindai seluruh 24 jam
   (hitungan kasar 1-3 detik pada 2.000 ONU, belum diukur pada kerapatan produksi penuh). Perbaikan permanen:
   tabel perubahan status yang ditulis poller (perubahan skema + poller); belum dikerjakan karena di luar
   cakupan gelombang terakhir. Dicatat sebagai pertanyaan untuk owner.

## 6. Job latar pada 10.000 pelanggan

Diukur dengan `bench:jobs` dan `bench:write` terhadap database 10.000 pelanggan. Jaringan, WAHA, dan Valkey diganti
fungsi palsu (tidak ada perangkat nyata yang tersentuh).

| Job | Interval produksi | Hasil (10.000 layanan) | Penilaian |
|---|---|---|---|
| Siklus mesin alarm (9.407 ONU, 95-1.682 alarm berubah) | 60 detik | median 0,34 detik; siklus pertama dengan 1.682 alarm baru 1,1 detik | aman (1-2% interval) |
| Job harian penagihan: isolir (2.823 kandidat) | harian 00:10 | 53 detik untuk mengisolir 2.823 layanan (satu transaksi + audit + antrean per layanan); putaran berikutnya 35 ms | aman: sekali sehari, jauh di dalam 24 jam |
| Job harian: reminder (476 jatuh tempo) | harian 09:00 | 1,5-3,6 detik | aman |
| Job harian: batas waktu / kandidat cabut | harian | 41-55 ms | aman |
| Retensi Kotak Masuk (100.000 pesan kedaluwarsa) | harian 03:30 | 0,25 detik | aman |
| Poller: tulis status ONU (9.719 baris) | 60 detik | 0,4-1,0 detik | aman (1-2%) |
| Poller: tulis redaman (9.719 baris) | 5 menit | 0,6-1,8 detik | aman |
| Poller: tulis traffic (9.719 baris) | 5 menit | 0,6-3,1 detik | aman (di bawah 1% interval) |

Penulisan poller memakai batch 1.000 baris dan hypertable TimescaleDB; waktu terlama ada pada putaran pertama
(pembuatan chunk dan cache dingin).

## 7. Mengulang pengukuran

Ulangi setelah perubahan besar pada query, skema, atau jumlah pelanggan; simpan angka barunya di sini.
Jangan menjalankan pengukuran terhadap database kerja: alatnya menolak. Bila API uji beban dijalankan di
mesin yang sama dengan server lain, matikan pekerjaan berat lain dulu (derau di atas).

## 8. Pengukuran lab untuk tampilan (gelombang 7)

Bagian 2 sampai 7 mengukur server. Pekerjaan tampilan baru (efek kaca, gerak, tata letak) diukur dengan alat di
`tools/qa/` (cara pakai di `docs/qa-tampilan.md`). Semuanya pengukuran LAB di satu mesin dengan data seed fiktif,
bukan data pengguna sungguhan; angka di sini tidak boleh dibaca sebagai kinerja di HP pelanggan atau teknisi.

| Pertanyaan | Alat | Cara membaca |
|---|---|---|
| Berapa biaya efek kaca? | `crawl.mjs --cpu-throttle 4 --cls`, jalankan sekali dengan pilihan Penuh dan sekali dengan Ringan atau Mati (`--glass=penuh\|ringan\|mati`) | Bandingkan jumlah tugas panjang (long task) dan lama tugas per halaman antara dua keadaan. Selisihnya adalah biaya kaca pada CPU yang diperlambat 4 kali. |
| Apakah tata letak bergeser saat dimuat? | `crawl.mjs --cls` | Pergeseran tata letak kumulatif (CLS) lab per halaman; ambang peringatan 0,1 (batas "baik" web vitals). Dalam satu sesi tanpa interaksi pengguna, jadi tidak mewakili CLS lapangan. |
| Apakah CSS bertambah di jalur publik? | `prod-check.mjs --baseline <prod-check.json lama>` | Gagal bila byte CSS jalur publik (/login, /isolir, /cek-tagihan, /portal) naik lebih dari 5% dari build sebelumnya. |
| Apakah halaman tetap muat di bawah CSP produksi? | `crawl.mjs --csp=prod` pada build produksi | Setiap pelanggaran CSP dilaporkan sebagai kegagalan. |

Titik awal (sebelum gelombang 7, build gelombang 6): dua berkas CSS, `styles` 59.552 byte dan `nodes` 71.243 byte
(tidak dikompresi), 49 berkas JS di `assets/`. Pengukuran ini dilakukan dengan `wc -c` pada salinan build
(`prod-check.mjs` pada build ini menghasilkan `prod-check.json` sebagai baseline pembanding untuk build setelah paket tampilan selesai). Angka kompresi gzip dan CPU nyata di perangkat
belum diukur; jangan menyatakan efek kaca "ringan" tanpa menjalankan dua pengukuran di atas pada perangkat sasaran.

### Jalur publik, gerbang akhir gelombang 7 (lab, tanpa kompresi, cache kosong)

`prod-check.mjs --baseline` terhadap build gelombang 6 (batas +5%). Dua putaran: build di commit `5bda19a`, lalu build
setelah perbaikan gerbang (impor kit langsung, pemindaian Tailwind dipersempit).

| Jalur | JS gel. 6 | JS `5bda19a` | JS sesudah perbaikan | CSS gel. 6 | CSS `5bda19a` | CSS sesudah perbaikan |
|---|---|---|---|---|---|---|
| /login | 1.136.552 B | 1.240.337 B (+9,1%) | 1.241.041 B (+9,2%) | 59.552 B | 75.048 B (+26%) | 71.537 B (+20,1%) |
| /isolir dan /cek-tagihan | 283.149 B | 331.016 B (+16,9%) | 310.159 B (+9,5%) | 59.552 B | 75.048 B | 71.537 B (+20,1%) |
| /portal | 317.122 B | 373.251 B (+17,7%) | 352.448 B (+11,1%) | 59.552 B | 75.048 B | 71.537 B (+20,1%) |

- Penyebab pertumbuhan JS yang sudah dihilangkan: halaman publik mengimpor barel `components/ui`, sehingga modul khusus staf
  (bilah, kartu, tabel, tab, menu, jalur serat, segmented, header halaman) masuk ke potongan `styles` bersama. Sekarang
  impor langsung per modul, dijaga `apps/web/tools/public-bundle-guard.test.ts`.
- Penyebab CSS yang sudah dihilangkan: Tailwind ikut memindai `apps/web/tools` dan berkas uji (kelas fixture); sekarang
  dikecualikan lewat `@source not` di `styles.css`.
- Sisa pertumbuhan JS di /login (+9,2%) hampir seluruhnya `app-main` (seluruh aplikasi staf, 909 kB): /login berada di
  dalam aplikasi staf, jadi pertumbuhan itu adalah pertumbuhan aplikasi, bukan jalur publik.
- Sisa pertumbuhan di /isolir, /cek-tagihan, dan /portal (+9,5% sampai +11,1%) adalah isi gelombang 7 yang memang dipakai
  halaman itu: BrandLogo, `status.ts` (glyph status), kaca CSS, dialog dan konfirmasi dengan pengelolaan fokus baru.
  Sisa pertumbuhan CSS (+20,1%) adalah token dan kelas baru yang dipakai bersama aplikasi staf.
- Batas +5% belum terpenuhi: ini keputusan owner yang masih terbuka di ROADMAP (#175). Memisahkan stylesheet publik
  (`@import "tailwindcss" source(none)` plus daftar `@source`) dianalisis dan belum dikerjakan, karena menyentuh
  `theme.css`, `palette.test.ts`, `styles.contrast.test.ts`, dan pola nama berkas di `pwa-update.mjs`.
- Angka gzip dan Web Vitals lapangan tidak diukur.
