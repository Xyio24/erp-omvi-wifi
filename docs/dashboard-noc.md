# Dashboard bisnis, grafik NOC, dan traffic live

## Dashboard (GET /api/dashboard)

Parameter: `months` (1-24, bawaan 12) dan `until` (bulan terakhir deret, `YYYY-MM`, bawaan bulan berjalan).
Batas bulan memakai Asia/Jakarta (timestamp dikonversi di SQL, kolom `date` dipakai apa adanya).

Definisi angka:

- Pelanggan per status: `fasum` = layanan FASUM yang belum berhenti; `active`/`isolated`/dst. tidak menghitung FASUM.
- PSB baru per bulan: `psb_date` (cadangan: tanggal aktivasi, lalu tanggal dibuat), tanpa FASUM.
- Berhenti (churn) per bulan: `terminated_at`, tanpa FASUM.
- MRR: jumlah harga paket layanan `active` non-FASUM (isolir tidak dihitung), total dan per paket.
- Pendapatan per bulan: pembayaran yang tidak void (`voided_at is null`) menurut `paid_at`, per metode.
- Tunggakan: layanan `active`/`isolated` non-FASUM dengan `next_due_date` lewat hari ini; nominal = satu siklus harga paket; dikelompokkan 1-7, 8-30, 31-90, >90 hari.
- Laba kas: kas masuk dikurangi kas keluar per bulan (`tx_date`), tanpa transfer antar akun dan kategori `exclude_from_pnl`.
- Kinerja teknisi: work order `validated`/`closed` per teknisi per bulan (validasi, lalu tutup, lalu submit); rata-rata jam dari event `assigned` pertama sampai `submitted_at`.
- Utilisasi PON: layanan belum berhenti di bawah area / 128; pengisian ODP: port terpakai / jumlah port.

Hak akses per bagian (respons berisi `access` dan bagian yang tidak boleh dilihat bernilai `null`):

| Peran | business | revenue | cash | technicians | network |
|---|---|---|---|---|---|
| owner, super_admin, admin | ya | ya | ya | ya | ya |
| kasir | ya | ya | tidak | tidak | tidak |
| noc | ya | tidak | tidak | tidak | ya |
| sales | ya | tidak | tidak | tidak | tidak |
| teknisi | tidak | tidak | tidak | tidak | tidak |

Catatan: admin menerima `cash` karena modul Keuangan penuh (laba rugi) memang hanya untuk admin; kasir tidak melihat saldo kas maupun laba di dashboard.

## ONU bermasalah (GET /api/noc/problem-onus)

RX ONU terakhir (sampel maksimal 2 hari) dinilai dengan `optical_thresholds` (aturan di `@omvi/core`, `assessOnuOptical`):
di bawah `rxCritDbm` = kritis, di bawah `rxWarnDbm` = peringatan, di atas `rxHighDbm` = terlalu kuat, atau turun LEBIH dari
`baselineDropDb` dari baseline instalasi. Baseline = pengukuran `onu_rx` tertua di `power_readings` dengan sumber
`install`, lalu `technician`, lalu `migration` (pembacaan SNMP tidak dipakai sebagai baseline).
Riwayat redaman per layanan (`/subscriptions/:id/optical`) juga mengembalikan `thresholds` dan `baselineOnuRxDbm` untuk pita ambang di grafik.

## Traffic live (GET /api/noc/subscriptions/:id/traffic/live, SSE)

API tidak pernah menghubungi perangkat.

- Mode `live` (pengaturan `noc.enabled` aktif dan ada router MikroTik aktif dengan password): API mempublikasikan permintaan
  ke channel Valkey `<prefix>:live:request`; poller (`apps/poller/src/live.ts`) membaca SATU pelanggan dari router
  (hanya perintah print) lalu menjawab di `<prefix>:live:sample:<id layanan>`. Bila poller tidak menjawab, API menampilkan
  sampel tersimpan terakhir dan memberi tahu klien.
- Mode `stored`: sampel terbaru di `traffic_samples` (diisi poller berkala).
- Event SSE: `ready` (mode, interval), `sample`, `notice`, `end` (`max_duration` atau `disconnect`).
- Pembatas: berhenti otomatis setelah 5 menit, maksimal 3 aliran bersamaan per pengguna dan 30 total (HTTP 429). Angka ini bawaan; owner/super admin mengubahnya di Pengaturan > Poller NOC (`noc.liveCharts`: perUser 1-10, total 5-100, durationMinutes 1-30) dan dibaca ulang setiap grafik baru dibuka tanpa restart,
  poller menggabungkan permintaan beruntun (minimal 1,5 detik per layanan), maksimal 2 pembacaan router bersamaan,
  dan router yang gagal dikenai backoff.
- Klien menampilkan hitung mundur "Berhenti otomatis dalam m:dd" dari `maxDurationMs` di event `ready` (tidak ditebak
  bila event itu belum datang). Status aliran (menyambung, berjalan, dijeda, berhenti, terputus) dan pemberitahuan dari
  server ditulis di satu baris `role="status"`; angka yang berubah tiap detik dan hitung mundur memakai `aria-live="off"`
  supaya pembaca layar tidak dibanjiri.
- Reverse proxy harus meneruskan SSE tanpa buffering (header `X-Accel-Buffering: no` sudah dikirim; di Nginx Proxy Manager
  bila perlu matikan proxy buffering untuk path `/api/`).

## Tampilan grafik NOC (`routes/noc-charts.tsx`, `routes/noc-model.ts`)

Opsi ECharts dibangun fungsi murni di `noc-model.ts` (diuji di `noc-model.test.ts`) lewat API tema `components/chart`;
komponen hanya mengirim data.

- **Redaman**: tiga garis (RX ONU, RX OLT, TX ONU) dengan gaya garis berbeda (penuh, putus-putus, titik), jadi tidak
  bergantung pada warna. Pita ambang bertuliskan di tempatnya: "Kritis < X dBm", "Peringatan < X dBm",
  "Terlalu kuat > X dBm"; baseline instalasi berupa garis berlabel "Baseline instalasi X dBm".
- **Traffic**: seri bernama **Unduh** (rx, ke pelanggan) dan **Unggah** (tx, dari pelanggan).
- **Linimasa status ONU**: segmen berlabel nama status bila lebarnya minimal 18% dari rentang; ringkasan persentase per
  status dan jumlah perubahan ditulis sebagai `aria-label` dan teks di bawahnya.
- Setiap grafik mengirim `summary` (kalimat ringkasan) dan `table` ke komponen `Chart`, yang memunculkan tombol
  **Tabel** berisi data yang sama.
- Tidak ada animasi grafik maupun indikator berdenyut; grafik live diam saat pengguna memilih gerak dikurangi.
- Halaman NOC (`/noc`) tidak mengganti seluruh halaman saat penyegaran ringkasan gagal: data terakhir tetap tampil dan
  baris meta di bawah judul menulis "Pembaruan tertunda, data terakhir pukul HH:MM" dengan tombol **Perbarui sekarang**.
  Data dianggap basi bila penyegaran gagal atau umurnya lebih dari dua kali interval (30 detik) ditambah 15 detik.
