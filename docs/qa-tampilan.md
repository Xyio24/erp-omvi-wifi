# QA tampilan dan alur di browser

Pemeriksaan semua halaman aplikasi di browser sungguhan (Chromium lewat Playwright), per role, di desktop 1366x768 dan HP 390x844,
ditambah build produksi (service worker, bundel publik, ukuran per rute). Dibuat di gelombang 5 sebagai pemeriksaan akhir sebelum go-live.
Semua data yang dipakai fiktif (akun `qa-*@test.local`, pelanggan "Pelanggan Contoh ...", IP 192.0.2.x, koordinat sekitar Monas).

## Cara mengulang

Tiga alat, semuanya di dalam repo dan aman dijalankan ulang kapan saja:

1. `apps/api/src/scripts/seed-qa.ts` mengisi database khusus QA dengan data sintetis untuk SEMUA halaman. Skrip menolak database `omvi`,
   `omvi_test`, nama selain `omvi_*`, dan host selain localhost. Password tiap akun dibuat ACAK saat dijalankan dan hanya ditulis ke berkas
   `--out` (simpan di luar repo; jangan di-commit).
   ```
   docker exec omvi-postgres-1 createdb -U omvi omvi_qa          # sekali
   # .env: DATABASE_URL=.../omvi_qa, lalu: corepack pnpm db:migrate
   corepack pnpm --filter @omvi/api exec tsx src/scripts/seed-qa.ts --out <folder-scratch>/creds.json --reset
   ```
   `--reset` mengosongkan semua tabel di database QA itu terlebih dahulu. Seed memakai API sungguhan (login per role, POST ke endpoint)
   sehingga aturan bisnis ikut teruji; butuh sekitar 2-3 menit.
2. `tools/qa/crawl.mjs` mengunjungi setiap halaman per role dan viewport, membuka dialog utama (desktop), lalu mencatat error konsol,
   respons 4xx/5xx, error boundary, overflow horizontal di HP, teks Inggris/placeholder, field tanpa label, tombol tanpa nama, fokus keyboard
   tak terlihat, dan dialog yang tak bisa ditutup. Screenshot disimpan di folder scratch (bukan di repo).
   ```
   # API dan web di port khusus (jangan port 3100/5173 milik pratinjau pemilik), mis. di dua terminal:
   #   (apps/api)  corepack pnpm exec tsx src/index.ts            dengan API_PORT=3212, BETTER_AUTH_URL=http://localhost:3212, WEB_ORIGIN=http://localhost:5212 di .env
   #   (apps/web)  OMVI_API_URL=http://127.0.0.1:3212 corepack pnpm exec vite --port 5212 --strictPort
   node tools/qa/crawl.mjs --creds <creds.json> --out <folder-scratch>/shots [--roles owner,kasir] [--viewports mobile] [--only /finance] [--fold] [--no-dialogs]
   ```
   `--fold` hanya mengambil layar pertama (gambar lebih mudah dibaca). Di Git Bash tambahkan `MSYS_NO_PATHCONV=1` bila memakai `--only /...`.
   Hasil: `results.json` dan `ringkasan.md` di folder `--out`.
3. `tools/qa/prod-check.mjs` memeriksa build produksi (`vite build` lalu `vite preview`): service worker terdaftar, halaman publik tidak memuat
   bundel staf, dan ukuran JS yang diunduh per rute dengan cache kosong.

## Cakupan

| Area | Yang diperiksa |
| --- | --- |
| Role | owner, super_admin, admin, kasir, noc, teknisi, sales (satu akun per role; teknisi kedua; pegawai tanpa akun) |
| Viewport | desktop 1366x768 dan HP 390x844 untuk setiap halaman dan role |
| Halaman staf | Dashboard, Pelanggan (daftar, baru, profil + 7 tab), Lead & Sales (daftar, baru, detail), Work Order (papan, baru, detail, validasi), Tugas Saya, Tiket (daftar, detail), Inbox WhatsApp, Pesan WhatsApp, Template Pesan, Kasir (bayar, riwayat, setoran), Penagihan (3 tab), Keuangan (7 tab), Inventaris (6 tab), Laporan (5 jenis), Topologi FTTH, Peta Jaringan, NOC, Alarm, Provisioning ONU, Perangkat ACS, Router MikroTik, Rekonsiliasi, Voucher Hotspot (+ cetak), Pegawai & Akses, Pengaturan, Status Server, halaman 404 |
| PWA teknisi (HP) | /teknisi, antrean, akun, detail WO, isi hasil kerja |
| Halaman publik | /login, /isolir, /cek-tagihan, /portal |
| Dialog | buka lewat tombol aksi pada tiap halaman (desktop): tambah layanan, ubah data, router, transaksi kas, mutasi stok, pegawai, WO, tiket, OLT/area, dst.; tutup dengan Escape dan tombol Batal/X. Dialog utama juga dicek manual di HP (tambah layanan, router, transaksi, mutasi): muat di layar, tidak overflow, tertutup dengan Escape |

Jumlah kunjungan: sekitar 600 (owner 158 pada putaran penuh dengan dialog, 444 untuk enam role lain pada putaran tanpa dialog, ditambah 8 halaman publik).
Gambar sebagian halaman dilihat langsung satu per satu (dashboard, profil pelanggan, WO, tiket, kasir, keuangan, inventaris, peta, topologi, NOC, alarm,
inbox, voucher dan lembar cetak, laporan, pengaturan, PWA teknisi, halaman publik, serta dialog); sisanya diperiksa oleh pemeriksaan otomatis di atas.

## Masalah yang ditemukan dan sudah diperbaiki

- Grafik dashboard melebar melewati layar HP (overflow horizontal); sekarang menyesuaikan lebar kontainer. Sumbu rupiah pada data kosong tidak lagi menampilkan pecahan.
- Tabel Pelanggan di HP menyembunyikan status; sekarang status tampil di baris nama.
- Header Inbox WhatsApp terpotong di HP; kolom daftar dengan teks panjang (jadwal pemeliharaan alarm, riwayat isolir, penjualan voucher, daftar router)
  tidak lagi terjepit menjadi satu kolom sempit (`min-w-[12rem]`).
- Akun kas di Keuangan menumpuk dan terpotong di HP; kini bertumpuk rapi. Filter Buku Kas (akun, tanggal, kategori, arah, cari) kini selebar layar di HP
  (sebelumnya "Masuk & keluar" dan placeholder pencarian terpotong).
- Galat 4xx (tidak punya akses, tidak ditemukan, input salah) tidak lagi diulang otomatis 2 kali oleh TanStack Query; hanya gangguan jaringan/5xx.
- Pesan galat jaringan kini berbahasa Indonesia ("Tidak dapat terhubung ke server...") di aplikasi staf, portal, dan halaman publik, bukan "Failed to fetch".
- Membuka URL halaman yang tidak ada di menu role (mis. kasir ke /work-orders, sales ke /noc) memunculkan "Gagal memuat data" dengan tombol "Coba lagi" yang
  tidak berguna. Sekarang galat 403 tampil sebagai "Akses ditolak" dengan penjelasan dan tanpa tombol coba lagi (komponen `ErrorBlock`, tes `isForbidden`).
- Field tanpa label (dibaca pembaca layar sebagai kosong): filter pegawai/akun pada Buku Kas, Kasbon, Laporan Keuangan, Mutasi stok, serta kolom cari transaksi
  dan kolom cari ACS kini punya `aria-label`.
- Lembar cetak voucher (`/voucher-hotspot/cetak`) tanpa batch/daftar voucher memanggil API dan menampilkan galat 400 mentah. Sekarang menampilkan petunjuk
  ("Pilih batch voucher dari halaman Voucher Hotspot...") dan tidak mengirim permintaan (tes `hasPrintTarget`).
- Panel "Layer peta" pada Peta Jaringan menutupi hampir seluruh peta di HP saat pertama dibuka; sekarang terlipat di layar kecil (tetap terbuka di desktop).
- Seed QA menyisakan layanan terisolir dan jatuh tempo sehingga halaman Penagihan, Isolir, dan Dashboard punya data.

## Build produksi (vite build + preview)

- Service worker: terdaftar dan aktif di `/teknisi` (scope `/`), `sw.js` dilayani dengan `Cache-Control: no-cache`, manifest 200.
- Halaman publik: /isolir dan /cek-tagihan memuat sekitar 274 kB JS (tanpa bundel staf, tanpa peta/grafik), /portal sekitar 307 kB.
  /login memuat bundel aplikasi staf (wajar: halaman itu bagian dari aplikasi staf).
- Sudah lazy-load: Peta Jaringan (maplibre, chunk `nodes` 1,1 MB / 305 kB gzip, hanya diunduh di /map dan pemilih peta), grafik (ECharts `chart-impl`,
  544 kB, hanya di Dashboard/NOC), Laporan, ACS, Keuangan, Inventaris, Kasir, Penagihan, Voucher Hotspot, Pesan, NOC, Alarm, Provisioning, dan halaman PWA teknisi.
- Bundel utama `app-main` 808 kB (235 kB gzip). Isinya React + TanStack + zod (362 kB sumber, datang dari `@omvi/core`) + rute yang dimuat langsung
  (Pelanggan, Work Order, Lead, Tiket, Inbox, Topologi, Router, Pengaturan, Pegawai). Dengan cache service worker dan jaringan LAN/Cloudflare ini bisa diterima;
  lihat "Masalah yang tersisa" untuk saran.
- Rute terberat (cache kosong): /map 2,7 MB, Dashboard 1,6 MB (termasuk grafik), rute lain 1,07-1,16 MB JS.

## Masalah yang tersisa / keputusan Anda

1. **Label yang janggal (tidak diubah, sesuai larangan mengganti label menu/tombol utama)**
   - Tombol di Peta Jaringan "Edit jalur kabel": kata "Edit" tidak konsisten dengan bagian lain yang memakai "Ubah". Sudah diganti menjadi "Ubah jalur kabel" (keputusan #136).
   - Kolom tanggal dan bulan memakai format bawaan browser (mm/dd/yyyy atau "July 2026" pada Chrome ber-bahasa Inggris); mengikuti bahasa browser/OS pengguna,
     bukan aplikasi. Chrome berbahasa Indonesia menampilkan dd/mm/yyyy.
2. **Bundel utama 235 kB gzip.** Rute Pelanggan, Work Order, Lead, Tiket, Inbox, Topologi, Router, Pengaturan bisa dipisah dengan `lazyRouteComponent`
   (butuh memindahkan fungsi `parse*Search` ke berkas terpisah seperti yang sudah dilakukan untuk Keuangan/Inventaris). Dikira hemat 100-150 kB gzip pada kunjungan
   pertama; belum dikerjakan karena bukan bug dan menyentuh banyak berkas yang sedang dipakai pengujian E2E.
3. **/teknisi memuat bundel aplikasi lengkap** (1,1 MB) dan baru kemudian di-cache service worker. Cukup untuk dipakai offline setelah kunjungan pertama; bundel khusus
   teknisi bisa dibuat bila kunjungan pertama di jaringan seluler terasa lambat.
4. **Header halaman /cek-tagihan** menampilkan "Layanan Internet" sampai pelanggan mencari ID (nama perusahaan baru diketahui dari hasil pencarian,
   agar halaman tidak membuka data tanpa input); /isolir dan /portal langsung menampilkan nama perusahaan.
5. **Menu "Pegawai & Akses", "Template Pesan", "Pengaturan" tampil untuk semua role** (hanya-baca untuk role non-admin; server tetap menolak ubah data). Sudah sesuai
   keputusan pemilik bahwa data tertentu terbuka dibaca; bila ingin disembunyikan untuk kasir/sales, itu keputusan pemilik.
6. **Sales melihat menu "Work Order"**, tetapi detail WO yang bukan miliknya menjawab 403 dan kini tampil "Akses ditolak". Perilaku ini sesuai aturan akses WO.
7. **Lembar cetak voucher** sengaja selebar A4 (194 mm); di HP digulir ke samping. Cetak dilakukan dari desktop.
8. **Dialog di HP** hanya dicek manual pada empat dialog utama; crawler otomatis membuka dialog hanya di desktop.
9. **Pemeriksaan fokus keyboard** otomatis melaporkan "fokus tak terlihat" pada halaman peta (Tab pertama jatuh ke `body`/kanvas peta); bukan pada kontrol form.
10. **Poller NOC dan Status Server** menampilkan keadaan kosong (poller nonaktif, folder status server belum dipasang) pada database QA; ini keadaan awal yang wajar
    dan pesan petunjuknya sudah jelas. Tampilan dengan data poller sungguhan baru bisa dicek setelah perangkat tersambung (tidak dilakukan di QA ini).

## Ringkasan hasil crawl akhir

- Putaran owner (158 kunjungan, semua tab URL, dialog): 14 halaman bertanda sebelum perbaikan; setelah perbaikan label dan halaman cetak voucher: 0 masalah
  selain item "tersisa" di atas.
- Putaran enam role lain (444 kunjungan): seluruh temuan adalah 403/404 dari membuka URL di luar hak role (bukan dari tautan menu), kini tampil sebagai "Akses ditolak".
  Tidak ada error JavaScript, error boundary, overflow horizontal, atau teks Inggris pada halaman yang boleh dibuka tiap role.
