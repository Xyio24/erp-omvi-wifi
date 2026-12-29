# Alarm NOC, korelasi root cause, tiket otomatis & notifikasi grup

Mesin alarm mengubah data mentah poller NOC (status ONU, redaman, status OLT/router) menjadi **alarm yang bisa
ditindaklanjuti**: satu alarm ODP/RK/PON/OLT menggantikan puluhan alarm ONU di bawahnya, tiket dibuat otomatis
(satu per gangguan) dan grup WhatsApp NOC diberi tahu tanpa banjir pesan.

- Aturan murni (tanpa I/O, diuji unit): `packages/core/src/alarms.ts`
- Mesin (worker): `apps/worker/src/alarm-engine.ts` (siklus), `alarm-queue.ts` (jadwal), `alarm-data.ts` (pemuat data),
  `alarm-tickets.ts` (tiket), `alarm-messages.ts` (pesan ke grup)
- API: `apps/api/src/routes/alarms.ts`, `apps/api/src/services/alarms.ts`
- Web: halaman **Jaringan > Alarm NOC** (`/noc/alarms`), kartu **Pengaturan > Alarm NOC**, bagian alarm di tab
  Jaringan profil pelanggan, penanda alarm di **Peta Jaringan**

## 1. Syarat jalan

Mesin **tidak berbuat apa-apa** bila salah satunya terpenuhi:

1. Poller NOC nonaktif (`Pengaturan > Poller NOC`, `noc.enabled = false`, bawaan): tidak ada data segar.
2. Mesin alarm dimatikan (`alarms.enabled = false`).

Siklus dijalankan worker (BullMQ job scheduler, antrean `alarm-engine`) setiap `noc.onuStateIntervalSec` (bawaan 60 detik;
berubah di Pengaturan berlaku tanpa restart). Dua worker bersamaan aman: satu siklus berjalan dalam satu transaksi database
yang memegang advisory lock, yang kedua melewati siklusnya.

## 2. Kondisi per ONU

Dari sampel terakhir `onu_state_samples` dan `onu_optical`:

| Alarm | Syarat | Tingkat |
| --- | --- | --- |
| `los` | status ONU LOS | minor (ONU), mayor/kritis (ODP/RK/PON) |
| `dying_gasp` | status dying gasp = **listrik pelanggan mati**, bukan putus kabel | info (ONU), minor (area) |
| `offline` | status offline | minor |
| `low_rx` | RX di bawah ambang peringatan/kritis (`optical_thresholds`) | minor / mayor |
| `high_rx` | RX di atas ambang terlalu kuat | minor |
| `degraded` | RX turun lebih dari `baselineDropDb` (2 dB) dari baseline instalasi | info |

Status `sync_mib`, `logging`, `auth_failed`, dan `unknown` tidak dinilai (peralihan/masalah konfigurasi). Redaman ONU yang
sedang LOS/dying gasp/offline tidak dinilai (hanya sisa bacaan lama).

### Data basi tidak pernah menjadi alarm

Sampel lebih tua dari 3x interval poller (minimal 3 menit untuk status, 15 menit untuk redaman) dianggap **tidak diketahui**:
tidak menambah dan tidak mereset hitungan debounce. Bila tidak ada satu pun sampel status yang segar, yang muncul hanya
satu alarm sistem **"Data NOC basi"** (poller mati / OLT tak terjangkau), bukan ratusan alarm ONU palsu.

## 3. Debounce

- Alarm muncul setelah `debounceCycles` (bawaan **2**) sampel BARU berturut-turut yang bermasalah.
- Alarm padam setelah `clearCycles` (bawaan **2**) sampel baik berturut-turut.
- Satu sampel dihitung sekali (`lastSampleAt`), jadi mesin yang berjalan lebih sering dari poller tidak menghitung sampel
  yang sama dua kali. Redaman (interval 5 menit) otomatis lebih lambat dari status (1 menit).
- Hitungan disimpan di tabel `alarm_conditions` (sumber kebenaran): worker yang restart melanjutkan, tidak mulai dari nol.
  Valkey hanya dipakai sebagai sumber status poll perangkat, bukan untuk hitungan.

## 4. Korelasi root cause

Ke atas sepanjang topologi **ONU > ODP (> ODP terusan) > RK > PON > OLT**:

- Sebuah **ODP** dinyatakan putus bila >= `correlationPercent` (bawaan **80%**) ONU AKTIF di bawahnya (termasuk ODP terusan)
  berstatus alarm LOS yang sudah lolos debounce, dengan minimal `minOnus` (bawaan **2**) ONU aktif. Hasilnya **satu alarm
  ODP**; alarm ONU di bawahnya menjadi **anak** (`parent_alarm_id`) dan disembunyikan dari daftar utama.
- **RK**: dihitung dari seluruh ONU di bawahnya lewat ODP-ODP-nya (termasuk ODP terusan). Syarat tambahan: minimal **dua
  ODP** terdampak, supaya satu ODP putus tidak menaikkan RK. Pilihan ini membuat alarm selalu dinaikkan ke simpul
  TERENDAH yang menjelaskan gangguan.
- **PON**: lewat RK-RK-nya (splitter 1:2 area); juga butuh minimal dua RK terdampak.
- **OLT**: OLT yang tidak menjawab SNMP (status poll gagal) = **alarm OLT**; semua alarm di bawahnya **ditekan** (tidak
  dihitung sama sekali, bukan hanya disembunyikan).
- **Dying gasp** mayoritas di satu ODP/RK menjadi alarm **"Pemadaman listrik area"** (minor), bukan gangguan kabel.
- **Router** yang tidak terjangkau menurut status poll menjadi alarm router (kritis); jumlah pelanggan terdampak tidak
  diketahui karena router tidak dipetakan ke ODP.

Alarm anak mengikuti induknya: bila induk padam (mis. persentase turun di bawah ambang), anak yang masih bermasalah
otomatis menjadi alarm akar; bila induk baru muncul, anak yang sudah ada dipindahkan di bawahnya (tanpa membuat alarm baru).

### Satu alarm terbuka per (lingkup, id, tipe); reopen atau baru?

Dijaga indeks unik parsial `alarms_open_scope_type`. Setelah padam, kemunculan berikutnya membuat **baris alarm baru**
(riwayat tiap kejadian terpisah, durasi tiap kejadian jelas). Tiket kejadian sebelumnya dipakai lagi bila masih aktif
(lihat di bawah), jadi gangguan putus-nyambung tidak membuat tiket berulang.

## 5. Tiket otomatis

Alarm **akar** di lingkup `autoTicketScopes` (bawaan `odp, rk, pon, olt`) yang sudah terbuka lebih dari
`autoTicketDelayMinutes` (bawaan **5**) dan tidak sedang dalam pemeliharaan terencana dibuatkan **satu** tiket:

- saluran `alarm`, kategori `internet_mati`, prioritas dari tingkat alarm (kritis = mendesak, mayor = tinggi, minor =
  normal, info = rendah), pelaku "Sistem NOC", deskripsi berisi kode lingkup dan jumlah pelanggan terdampak
  (tanpa data pribadi);
- alarm anak memakai tiket induknya (`alarms.ticket_id` disalin); **tidak pernah satu tiket per ONU**;
- bila alarm anak sudah punya tiket sebelum induknya muncul (gangguan meluas), induk memakai tiket itu;
- bila lingkup yang sama bermasalah lagi dan tiket sebelumnya masih aktif, tiket itu dipakai lagi dengan catatan;
- saat alarm padam, tiket diberi catatan **"Alarm pulih"**. Tiket **tidak** diselesaikan otomatis kecuali
  `autoResolveTicket` diaktifkan (bawaan mati: staf yang menutup tiket).

## 6. Notifikasi grup WhatsApp NOC

Template `ALARM_NOC` (saat muncul) dan `ALARM_NOC_PULIH` (saat pulih), otomatis-saja, ke target `noc_group`
(Pengaturan > WhatsApp, blok Grup WhatsApp NOC, atau Pesan WhatsApp > Grup tujuan; chat ID wajib diisi dan grup harus aktif). Lewat `message_outbox` seperti pesan lain:
selama **kirim otomatis WhatsApp mati** (bawaan) pesan berstatus **ditahan** dan tidak terkirim sungguhan.

- hanya alarm akar di lingkup `notifyScopes`; alarm anak tidak punya pesan sendiri;
- paling banyak **satu pesan per lokasi** per `notifyMinIntervalMinutes` (bawaan 15); alarm yang menunggu jeda diumumkan
  di siklus berikutnya bila masih terbuka;
- bila `digestThreshold` (bawaan 3) alarm atau lebih perlu diumumkan dalam satu siklus: **satu pesan ringkasan**;
- pemulihan hanya diumumkan untuk alarm yang pernah diumumkan; banyak pemulihan sekaligus juga diringkas;
- alarm dalam pemeliharaan terencana tidak diumumkan.

### Laporan harian kestabilan

Template `LAPORAN_HARIAN_NOC`, ke target `noc_group` yang sama, lewat `message_outbox` yang sama (jadi ikut tertahan
selama kirim otomatis WhatsApp mati). Antrean `noc-report` di worker:

- **Otomatis** tiap hari pukul 16.00 WIB. Bisa dimatikan di Pengaturan > WhatsApp > Laporan harian NOC (kunci `noc_report`,
  bawaan menyala). Satu laporan terjadwal per tanggal bisnis (kunci idempoten), jadi worker yang restart tidak mengirim ganda.
- **Manual**: tombol "Kirim laporan sekarang" di blok yang sama (`POST /api/noc-report/send`, Admin, NOC, Owner, Super Admin).
  Setiap klik membuat satu pesan baru dan tidak terpengaruh saklar jadwal.
- Isi (24 jam terakhir, hanya layanan aktif): persentase online dibanding kemarin, jumlah online/offline sekarang,
  alarm baru per tingkat, yang pulih dan yang masih terbuka, gangguan terbesar, pelanggan yang sering putus atau lama
  offline (hanya ID pelanggan, tanpa nama dan nomor karena dikirim ke grup), redaman ONU di bawah ambang, tiket otomatis,
  dan catatan bila data poller basi.
- Hanya membaca database: tidak menghubungi router, OLT, atau pelanggan. Bila Chat ID grup NOC kosong, laporan dilewati
  dan tercatat di log worker (`[laporan-noc]`).

## 7. Pemeliharaan terencana

Di tab **Pemeliharaan** halaman Alarm NOC: pilih ODP/RK/PON/OLT/router, rentang waktu (maks. 14 hari) dan alasan.
Selama berlaku, alarm di lingkup itu **dan di bawahnya** (pemeliharaan RK menutup ODP di bawahnya) tidak membuat tiket
otomatis dan tidak diumumkan; alarm tetap tercatat. Bila alarm masih terbuka setelah jendela berakhir, tiket dan pesan
mengikuti aturan biasa. Pembuatan dan pembatalan tercatat di audit log. Daftar jadwal menandai tiap jendela **Terjadwal**
atau **Sedang berlaku**; tombol **Batalkan** meminta konfirmasi ("Batalkan pemeliharaan?", tombol **Ya, hentikan pemeliharaan**) sebelum
jadwal dihapus. Tombol **Simpan jadwal** yang belum bisa ditekan menulis alasannya di sebelahnya (lingkup belum dipilih
atau alasan kurang dari 3 huruf).

## 8. Yang dilihat NOC

- **Alarm NOC** (`/noc/alarms`, role admin/noc; owner dan super admin selalu): alarm akar urut tingkat tertinggi dan
  terlama; anak bisa dibuka lewat tombol **Buka alarm di bawahnya**; durasi berjalan; tautan tiket; **Ack** dengan
  catatan (alarm tetap terbuka sampai pulih); detail dengan daftar pelanggan terdampak dan status ONU-nya; riwayat
  bernomor halaman; filter berlabel **Lingkup**, **Tingkat**, **Jenis**, dan **Area**. Daftar menyegarkan diri tiap 15
  detik; lencana di menu menunjukkan jumlah alarm akar terbuka. Peran lain tidak memanggil API alarm sama sekali: halaman
  langsung menulis bahwa akses tidak tersedia.
- **Tingkat alarm** selalu tertulis sebagai label berikon, tidak hanya warna: **Kritis** = label berisi penuh (ikon ■),
  **Mayor** = label berwarna muda (ikon ■), **Minor** dan **Info** = label peringatan (ikon ▲). Status alarm: **Aktif**,
  **Sudah di-ack**, **Pulih**.
- **Halaman NOC** (`/noc`): pita **Kondisi jaringan** di atas. "Normal: X dari Y ONU online" bila tidak ada alarm akar
  mayor/kritis aktif; selain itu "N gangguan aktif · M pelanggan terdampak" (ditulis "minimal M" bila ada alarm router
  yang jumlah terdampaknya tidak diketahui) dan pita itu menjadi tautan ke Alarm NOC.
- **Peta Jaringan**: ODP/RK/OLT dan rumah pelanggan (alarm LOS/dying gasp/offline) yang punya alarm diberi penanda
  alarm terpisah di pojok kanan atas titiknya: ■ untuk mayor/kritis, ▲ untuk minor/info. Penanda ini tidak mengganti
  warna dasar titik, jadi status layanan dan kapasitas ODP tetap terbaca. Tingkat alarm juga tertulis di popup.
- **Profil pelanggan > Jaringan**: kartu **Alarm jaringan** (hanya untuk peran yang boleh melihat alarm) berisi alarm ONU
  pelanggan, penyebab di atasnya (mis. "ODP ... terputus"), dan riwayat terakhir. Bila gagal dimuat, kartu menulis
  galatnya dengan tombol **Coba lagi**; bila belum ada alarm, kartu menulis "Belum ada alarm untuk layanan ini."

## 9. Pengaturan (`alarms`)

| Kunci | Bawaan | Arti |
| --- | --- | --- |
| `enabled` | true | saklar mesin (poller NOC juga harus aktif) |
| `debounceCycles` | 2 | siklus sebelum muncul |
| `clearCycles` | 2 | siklus sebelum padam |
| `correlationPercent` | 80 | ambang korelasi (%) |
| `minOnus` | 2 | ONU aktif minimum agar korelasi berlaku |
| `autoTicketScopes` | odp, rk, pon, olt | lingkup yang dibuatkan tiket |
| `autoTicketDelayMinutes` | 5 | jeda sebelum tiket |
| `autoResolveTicket` | false | selesaikan tiket saat semua alarm pulih |
| `notifyScopes` | odp, rk, pon, olt, router | lingkup yang diumumkan |
| `notifyMinIntervalMinutes` | 15 | jeda pesan per lokasi |
| `digestThreshold` | 3 | jumlah alarm sekaligus yang diringkas |

## 10. Cara menguji tanpa perangkat

Tidak perlu OLT, router, WAHA, maupun poller sungguhan:

```bash
corepack pnpm --filter @omvi/core test -- alarms          # aturan murni dengan fixture (LOS massal, 50%, dying gasp, RK/PON/OLT, debounce)
corepack pnpm --filter @omvi/worker test -- alarm-engine  # mesin terhadap database uji: upsert idempoten, restart, data basi, tiket, pemeliharaan, pesan
corepack pnpm --filter @omvi/api test -- alarms           # API: RBAC, daftar/riwayat/detail, ack, pemeliharaan, pengaturan
```

Tes worker memasukkan sampel status langsung ke `onu_state_samples`, memajukan jam mesin buatan, dan memakai pembaca status
perangkat palsu; semua data fiktif (kode `UJI...`, IP 192.0.2.x, grup WhatsApp palsu). Pesan hanya masuk `message_outbox`
dengan status ditahan.

Untuk mencoba di development: aktifkan poller NOC dengan data uji, atau isi `onu_state_samples` manual untuk beberapa
layanan pada satu ODP (status `los`, dua sampel berturut-turut dengan jeda 1 menit) lalu lihat satu alarm ODP muncul di
halaman Alarm NOC. Jangan menulis data uji ke database `omvi` yang berisi data asli.
