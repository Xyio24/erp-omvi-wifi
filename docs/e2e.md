# Uji E2E (Playwright)

Uji end-to-end memakai browser sungguhan (Chromium) terhadap API, worker, dan web yang dijalankan sendiri oleh
paket `apps/e2e` (`@omvi/e2e`). Semua data **sintetis** (nama "Pelanggan Contoh ...", email `@test.local`, nomor
`0812-0000-xxxx`, koordinat sekitar Monas, IP `192.0.2.x`), dan tidak ada panggilan ke dunia luar: WhatsApp (WAHA),
MikroTik, OLT, dan payment gateway tetap **dry-run / manual / simulator**.

> Repo ini publik: jangan menaruh data pelanggan asli, kunci API, atau kata sandi asli di fixture maupun spec.

## 1. Yang dijalankan

| Komponen | Port | Keterangan |
|---|---|---|
| API | `3211` | `apps/api` apa adanya, env dari E2E (kunci acak per run) |
| Web | `5211` | build produksi (`vite build` ke `apps/e2e/.run/web-dist`) lalu `vite preview`; `/api` diteruskan ke API |
| Worker | - | `apps/worker` sungguhan dengan `WORKER_QUEUE_PREFIX=omvi-e2e` (antrean billing, jaringan, OLT, hotspot, gateway) |

Port 3100, 5173, dan 3000 (development biasa) sengaja tidak dipakai, jadi E2E bisa berjalan bersamaan dengan `pnpm dev`.

Prasyarat: PostgreSQL (PostGIS + TimescaleDB, `corepack pnpm infra:up`) dan Valkey berjalan, serta `.env` berisi
`DATABASE_URL` dan `REDIS_URL`. Di CI keduanya adalah service container.

### Database terpisah dan aman

- Database E2E bernama `<nama database di DATABASE_URL>_e2e` (mis. `omvi_e2e`), atau isi `E2E_DATABASE_URL` sendiri.
- Skrip reset **menolak** nama yang tidak berakhiran `_e2e`, juga `omvi` dan `omvi_test`. Database development
  tidak pernah disentuh.
- Setiap run: database dihapus dan dibuat ulang, migrasi dijalankan, seed standar, lalu fixture dibuat lewat route API nyata.
- Kata sandi semua akun uji, kunci auth, kunci enkripsi, kunci HMAC WAHA, dan rahasia simulator gateway **dibuat acak
  tiap run** dan hanya disimpan di `apps/e2e/.run/state.json` (diabaikan git).
- Kunci Valkey memakai awalan khusus (`omvi-e2e:*`, `noc_e2e:*`) dan dibersihkan saat reset.

## 2. Menjalankan lokal

```bash
corepack pnpm install
corepack pnpm --filter @omvi/e2e exec playwright install chromium   # sekali saja (di Linux tambah --with-deps)

corepack pnpm e2e                       # reset database, jalankan server, semua spec, matikan server
corepack pnpm e2e tests/05              # satu spec (argumen diteruskan ke playwright test)
corepack pnpm --filter @omvi/e2e report # buka laporan HTML terakhir
```

Run pertama membangun web (beberapa menit); setelah itu spec berjalan berurutan dalam satu worker.

### Siklus cepat saat menulis spec

Bangun dan nyalakan server sekali, lalu ulangi spec tanpa reset:

```bash
corepack pnpm --filter @omvi/e2e serve          # reset + build + nyalakan server (biarkan terminal terbuka)
E2E_REUSE_SERVERS=1 corepack pnpm e2e tests/02  # di terminal lain: pakai server yang sudah hidup
corepack pnpm --filter @omvi/e2e down           # hentikan sisa server E2E bila proses terputus
```

Variabel opsional: `E2E_SKIP_RESET=1` (pakai database yang ada), `E2E_SKIP_BUILD=1` (pakai build web sebelumnya),
`E2E_WEB_MODE=dev` (vite dev server, tanpa build), `E2E_REUSE_SERVERS=1`, `E2E_API_PORT`, `E2E_WEB_PORT`,
`E2E_DATABASE_URL`, `E2E_QUEUE_PREFIX` dan `E2E_NOC_PREFIX` (awalan kunci Valkey), `E2E_AXE_STRICT=1` (spec 14, bagian 6).

### Beberapa agen atau worktree di satu mesin

Port, database dan awalan Valkey bawaan (3211, 5211, `omvi-e2e`) dipakai bersama, jadi saat beberapa worktree menjalankan E2E bersamaan
SEMUA variabel berikut harus diisi sendiri-sendiri (reset menghapus dan membuat ulang database E2E; Valkey dan pratinjau pemilik dipakai bersama):

```
E2E_API_PORT=<port api>  E2E_WEB_PORT=<port web>  E2E_DATABASE_URL=postgres://.../<nama>_e2e
E2E_QUEUE_PREFIX=omvi-<kunci>-e2e  E2E_NOC_PREFIX=noc_<kunci>_e2e
```

Jangan memakai port 3000, 3100 dan 5173 (pratinjau pemilik). Vite menolak dua proses `preview` untuk proyek yang sama (kunci perintah): bila Anda
juga menyajikan build lain untuk crawler QA, pakai `tools/qa/serve-dist.mjs`, bukan `vite preview`. Bila disk sistem hampir penuh, arahkan
`TEMP` dan `TMP` ke disk lain, karena Playwright menulis profil browser sementara di sana.

## 3. Fixture

`apps/e2e/src/fixtures.ts` membuat (lewat `app.request` ke API nyata, bukan SQL mentah, kecuali status yang memang
tidak punya jalur UI seperti isolir):

- Akun untuk setiap peran: owner, super admin, admin, kasir, NOC, dua teknisi, sales.
- Topologi: OLT, 4 port PON, area `TSTM`, RK, 8 ODP (8 port), router contoh tanpa kredensial.
- Paket (seed), akun kas, barang stok (kabel, konektor), data perusahaan & cara bayar fiktif.
- Pelanggan di beberapa keadaan: isolir, menunggak, lancar, publik, tiket, inbox, portal (ONU terdaftar),
  gateway (isolir), dan lima pelanggan di satu ODP khusus untuk skenario alarm.

Fixture ditulis ke `apps/e2e/.run/fixtures.json` dan dibaca spec lewat `fixtures()`.

## 4. Daftar spec

| Spec | Alur |
|---|---|
| `01-login-menu` | Login per peran, menu yang tampil, URL terlarang menampilkan status tanpa akses |
| `02-psb-lead-sampai-validasi` | Lead, konversi PSB, WO, teknisi (viewport HP) mengisi SN/redaman/foto/material, validasi super admin: layanan aktif, pembayaran masuk kas, stok berkurang, pesan AKTIVASI tertahan |
| `03-kasir-bayar-pelanggan-isolir` | Kasir menerima bayar pelanggan isolir: aktif, aksi pulihkan dry-run, konfirmasi tertahan, kuitansi |
| `04-penagihan-kandidat-isolir` | Job harian dijalankan (mode manual: hanya kandidat), isolir massal lewat alur manual dry-run |
| `05-tiket-wo-gangguan` | Tiket, WO gangguan, hasil teknisi, validasi, tiket selesai, TIKET_SELESAI tertahan |
| `06-halaman-publik` | `/cek-tagihan` (nama tersamar, galat generik) dan `/isolir` |
| `07-portal-pelanggan` | Link login dari staf, Beranda, Riwayat, Lapor gangguan (saluran portal), Ganti WiFi dry-run, portal nonaktif = 404 |
| `08-payment-gateway-simulator` | Checkout portal, webhook "lunas" bertanda tangan (dikirim dua kali): satu pembayaran, layanan pulih |
| `09-alarm-noc` | LOS massal satu ODP: satu alarm ODP dengan anak, tiket otomatis setelah jeda, status peta, pemulihan |
| `10-inbox-whatsapp` | Webhook WAHA bertanda tangan, percakapan, balasan manual wa.me, buat tiket |
| `11-hotspot-voucher` | Profil, batch (sinkron dry-run), halaman cetak, penjualan, transaksi kas |
| `12-laporan` | Semua tab laporan dan unduhan CSV serta XLSX |
| `13-csp-produksi` | CSP produksi dari `infra/caddy/Caddyfile` ditempel ke respons dokumen: dashboard (ECharts), peta (MapLibre), NOC, laporan, Bantuan, Kesiapan Go-Live, Impor Data, kuitansi, cetak voucher, halaman publik (CSP portal untuk `/portal`) dan service worker `/teknisi` tanpa pelanggaran CSP; permintaan ke host luar dibatalkan |

| `14-aksesibilitas` | axe (WCAG 2.0 A/AA, 2.1 AA, 2.2 AA) pada masuk, kerangka aplikasi, dashboard, Bantuan dan Impor Data, di desktop dan HP sentuh: 0 pelanggaran serius atau kritis (bagian 6) |
| `15-kerangka-gulir` | Dokumen tidak pernah bisa digulir di 29 menu staf (desktop 1280x720 dan HP 390x844): roda di bilah atas dan tombol End tidak menggeser kerangka, dan teks sr-only di bawah lipatan terpotong oleh `<main>` |
| `16-impor-data` | Menu Impor Data dengan berkas .xlsx sintetis (`src/import-fixtures.ts`, singkatan area dan kode PON acak per putaran): unggah lewat pemilih berkas, dikenali, simulasi tidak menulis, simpan terkunci lalu dialog konfirmasi, area tersimpan, simulasi ulang "tidak ada perubahan", unduh laporan, Bandingkan, hapus semua berkas; berkas salah (bukan .xlsx, bukan zip, tanpa tab dipakai), tab kurang dan berkas ganda, urutan salah (Pelanggan sebelum Topologi), Password PPPoE bersama kosong, jawaban server hilang (simulasi dan penyimpanan), admin tanpa menu, super admin tanpa tombol kunci; axe pada hasil simulasi dan dialog |

Spec 13 juga memuat kerangka staf di bawah CSP produksi untuk tiga pilihan "Efek kaca" (`omvi.glass`: penuh, ringan, mati).
Konfigurasi Playwright memakai tema terang dan `reducedMotion: "reduce"` supaya transisi tidak membuat tes goyah.

Setiap spec mandiri dan bisa diulang: spec yang mengubah status fixture (mis. isolir) mengembalikannya di awal, dan
data yang harus unik (nomor ONU, subjek tiket, nama profil) dibuat per run.

## 5. Pekerjaan worker: worker nyata atau helper

- **Worker nyata** ikut berjalan (prefix antrean `omvi-e2e`) untuk semua yang memang lewat antrean: job billing
  ("Jalankan sekarang"), aksi jaringan isolir/pulihkan, aksi OLT (Ganti WiFi), sinkron hotspot, dan job gateway.
  Spec menunggu hasilnya lewat polling database (`eventually()`), tanpa `sleep` tetap.
- **Helper dengan waktu terkendali** untuk mesin alarm: `apps/e2e/src/scenarios/alarms.ts` menyisipkan sampel status
  ONU sintetis dan menjalankan `createAlarmEngine` NYATA dengan jam yang dimajukan (siklus 0..11 menit), jadi tiket
  otomatis (jeda 5 menit) terjadi tanpa menunggu. Setting `noc.enabled` hanya menyala selama siklus berjalan supaya
  siklus waktu-nyata worker tidak ikut menghitung sampel ini. Poller/SNMP/OLT tidak dipakai.
- **Webhook bertanda tangan**: webhook gateway (rahasia simulator) dan WAHA (HMAC-SHA512) ditandatangani di spec
  dengan kunci acak run ini, lalu dikirim ke API lewat HTTP biasa.

## 6. Menulis spec baru

- Pakai pencari yang aksesibel (`getByRole`, `getByLabel`, `getByText`). Tambah `data-testid` hanya bila tidak ada
  yang aksesibel, dan jangan bergantung pada kelas CSS atau piksel.
- Login lewat `loginUI(page, "kasir")`; panggilan API langsung lewat `apiAs("owner")`; verifikasi data lewat `query()`
  (SQL baca/tulis ke database E2E, parameter selalu di-bind).
- Jangan menambah panggilan ke layanan luar. Bila fitur butuh WhatsApp/MikroTik/OLT, tetap dry-run dan periksa catatannya.
- Pastikan spec bisa diulang tanpa reset database.

## 6. Aksesibilitas (spec 14)

`apps/e2e/a11y/axe.ts` memindai halaman dengan `@axe-core/playwright` (dependensi dev, lisensi MPL-2.0). Yang menggagalkan tes: pelanggaran berdampak
serius atau kritis. Hasil "incomplete" (perlu ditinjau manusia, mis. kontras di atas gambar) dilampirkan ke laporan HTML (`axe-<halaman>.json`) dan dicetak ke konsol.

`apps/e2e/a11y/known-issues.json` adalah ratchet untuk pelanggaran lama: tiap entri `{ page, rule, maxNodes, note }` menoleransi paling banyak
sekian node; bertambah = gagal, berkurang = pesan "perbarui known-issues.json". Pada commit awal gelombang 7 daftar itu kosong (0 pelanggaran serius atau kritis
di empat halaman kunci). Gerbang akhir menjalankan `E2E_AXE_STRICT=1 corepack pnpm e2e tests/14`, yang mengabaikan daftar. Semua halaman dan role dicakup
crawler `tools/qa/crawl.mjs --axe` (lihat `docs/qa-tampilan.md`); spec 14 hanya menjaga halaman kunci di dalam suite E2E.

Menambah halaman ke spec 14: tambahkan satu entri ke `TARGETS` (kunci, jalur, penanda siap, dan selektor pihak ketiga yang dikecualikan seperti `canvas`).

## 7. CI

Job **E2E (Playwright)** di `.github/workflows/ci.yml` berjalan paralel dengan job lain: service PostgreSQL
(`timescale/timescaledb-ha:pg18`) dan Valkey, Chromium dengan `--with-deps`, retry 1 kali (`CI=true`), dan
mengunggah laporan HTML + trace + log server sebagai artefak bila gagal. Lokal retry 0.

## 8. Catatan

- Satu worker Playwright berurutan karena semua spec berbagi satu database; server tidak dijalankan paralel.
- Voucher hotspot tetap "Dibuat" selama sinkron dry-run, jadi spec hotspot menyalakan
  `hotspot.allowSaleUnsynced` (pengaturan yang memang ada untuk keadaan ini) di database E2E saja.
- Halaman `/isolir` yang "mengenali" pelanggan butuh alamat klien dari jaringan isolir (bukan loopback), jadi
  hanya keadaan tidak dikenali yang diuji.
- Peta memakai WebGL; status marker alarm diverifikasi lewat `GET /api/alarms/map` dan legenda "Alarm NOC".
