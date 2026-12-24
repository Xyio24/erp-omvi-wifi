# QA tampilan dan alur di browser

Pemeriksaan semua halaman aplikasi di browser sungguhan (Chromium lewat Playwright), per role, di lima ukuran layar, dengan
pemeriksaan otomatis untuk aksesibilitas, ukuran sentuh, kursor, fokus papan ketik, gerak dan transparansi, state galat dan kosong,
pergeseran tata letak (lab), CSP produksi, klik aman untuk setiap kontrol, hasil cetak dan pembaruan PWA.
Alat dibuat di gelombang 5 dan diperluas di gelombang 7 (redesain tampilan). Semua data yang dipakai fiktif
(akun `qa-*@test.local`, pelanggan "Pelanggan Contoh ...", IP 192.0.2.x, koordinat sekitar Monas).

Keluaran alat (screenshot, PDF, laporan) berisi tampilan aplikasi dan TIDAK PERNAH masuk repo (repo publik; `.gitignore` memuat `qa-out/`).
Tulis selalu ke folder di luar repo.

## 1. Alat

| Alat | Fungsi |
| --- | --- |
| `apps/api/src/scripts/seed-qa.ts` | Mengisi database QA khusus dengan data sintetis untuk semua halaman dan keadaan bersyarat (bagian 5). |
| `tools/qa/crawl.mjs` | Crawler: kunjungi halaman per role dan viewport, jalankan pemeriksaan (bagian 3), ambil screenshot, klik aman (bagian 4). |
| `tools/qa/inventory.mjs` | Inventaris statis semua elemen interaktif JSX dan pemeriksaan penutupan R-35 (bagian 4). |
| `tools/qa/compare.mjs` | Halaman `index.html` berdampingan sebelum/sesudah (bagian 6). |
| `tools/qa/print-pdf.mjs` | PDF kuitansi A5, struk 58mm dan voucher A4 plus pemeriksaan media print (bagian 7). |
| `tools/qa/pwa-update.mjs` | Uji pembaruan PWA teknisi: build lama lalu build baru (bagian 8). |
| `tools/qa/serve-dist.mjs` | Sajikan satu build `apps/web/dist` di port tertentu dengan `/api` diteruskan ke API uji (build sebelum dan sesudah berdampingan). |
| `tools/qa/prod-check.mjs` | Build produksi: service worker, bundel publik, ukuran JS dan CSS per rute, batas +5% jalur publik. |
| `apps/e2e/tests/14-aksesibilitas.spec.ts` | axe pada masuk, kerangka, dashboard dan Bantuan (desktop dan HP) di dalam suite E2E. |

## 2. Menjalankan

Semua alat memakai `--base` WAJIB (tanpa bawaan). Port 3000, 3100 dan 5173 (pratinjau pemilik) serta port gelombang lain ditolak oleh alat;
pakai hanya port yang ditugaskan. Alat hanya mau menghubungi `localhost` atau `127.0.0.1`.

```
# 1. Database QA dan data (sekali; --reset mengosongkan database QA itu; seed menolak database omvi dan omvi_test)
docker exec omvi-postgres-1 createdb -U omvi omvi_<nama>_qa
# .env: DATABASE_URL=.../omvi_<nama>_qa, lalu: corepack pnpm db:migrate
# STORAGE_DIR (folder di luar repo) juga untuk seed: seed menulis logo fiktif ke sana. Tanpa itu logo masuk ./storage
# dan API yang memakai STORAGE_DIR lain menjawab 404 untuk /api/public/company/logo.
STORAGE_DIR=<folder-di-luar-repo> corepack pnpm --filter @omvi/api exec tsx src/scripts/seed-qa.ts --out <folder-di-luar-repo>/creds.json --reset

# 2. API di port Anda, dengan prefix antrean sendiri (Valkey dipakai bersama)
#    env: API_PORT, BETTER_AUTH_URL, WEB_ORIGIN (asal web uji), WORKER_QUEUE_PREFIX, NOC_KEY_PREFIX, STORAGE_DIR di luar repo
node --import tsx apps/api/src/index.ts            (dari folder apps/api)

# 3. Web: build produksi disajikan statis (wajib untuk --csp=prod; server dev Vite menyuntik skrip inline)
corepack pnpm --filter @omvi/web build
node tools/qa/serve-dist.mjs --dist apps/web/dist --port <port web> --api http://127.0.0.1:<port api> --api-origin <WEB_ORIGIN API>

# 4. Crawler
node tools/qa/crawl.mjs --base http://localhost:<port web> --creds <creds.json> --out <folder-di-luar-repo>/hasil [opsi]
```

`creds.json` berisi password acak per akun dan ID contoh; simpan di luar repo. Di Git Bash tambahkan `MSYS_NO_PATHCONV=1` bila memakai `--only /...`.
Jangan menjalankan `vite preview` bersamaan dengan E2E di proyek yang sama: Vite menolak dua proses preview (kunci perintah); itulah alasan
adanya `serve-dist.mjs`. Bila disk sistem hampir penuh, arahkan `TEMP` dan `TMP` ke disk lain sebelum menjalankan Playwright.
`serve-dist.mjs` menyajikan `.mjs` sebagai `text/javascript`: worker MapLibre (`assets/maplibre-gl-worker-*.mjs`) adalah module worker dan
ditolak browser bila tipe kontennya lain ("Worker failed to load" di `/map`). Bila galat itu muncul lagi, periksa tipe konten berkas worker dahulu.

Peta `/map` (gelombang 7b): penanda digambar di kanvas saat peta dimuat (tanpa URL gambar), jadi `--csp=prod` cukup mengizinkan `worker-src 'self' blob:`.
Legenda ada di chip **Keterangan**; kabel satu warna dengan kelas dari tebal dan pola garis; lencana alarm persegi merah (mayor/kritis) dan
segitiga kuning (minor/info) di layer terpisah. Penanda yang dicek crawler: panel **Kontrol peta** (lembar bawah di HP), pencarian
**Cari kode ODP/pelanggan**, Escape menutup info titik, dan `ErrorState` "Sebagian data peta gagal dimuat" pada `--inject=error`.

## 3. Crawler: opsi dan ambang

Viewport: `mobile360` (360x800) dan `mobile` (390x844) memakai `isMobile` dan `hasTouch` sehingga gaya `pointer: coarse` berlaku;
`tablet` (1024x768, penunjuk halus); `desktop` (1366x768); `wide` (1440x900). Bawaan: kelima-limanya (`--viewports a,b` untuk memilih).
Role: `owner`, `super_admin`, `admin`, `kasir`, `noc`, `teknisi`, `sales`, `publik` (tanpa sesi) dan `portal` (pelanggan masuk lewat tautan satu kali
yang dibuat owner; tidak ada pengaturan yang diubah). `--roles a,b` untuk memilih; `--no-public` melewati halaman publik.

| Opsi | Pemeriksaan | Ambang (gagal bila) |
| --- | --- | --- |
| (selalu) | error konsol, respons 4xx/5xx, error boundary, teks Inggris/placeholder, field tanpa label, tombol tanpa nama, tautan kosong, gambar rusak, landmark (main, header, nav, footer), judul halaman | ada |
| (selalu) | overflow horizontal `documentElement` dan `main` | `scrollWidth > innerWidth` pada 360 dan 390 (gagal); di layar lain peringatan |
| (selalu) | `scroll-padding-top/bottom` pada wadah gulir (`main` atau jendela) bila bar tetap/lengket menumpuk di atasnya | padding lebih kecil dari tinggi bar |
| `--axe` | axe dengan tag wcag2a, wcag2aa, wcag21aa, wcag22aa | pelanggaran serius atau kritis; "incomplete" dicatat untuk ditinjau |
| `--tap` | ukuran target sentuh (hanya viewport sentuh) | di bawah 44px (48px di `/teknisi*`); tautan sebaris dalam kalimat dikecualikan |
| `--cursor` | `cursor` pada kontrol | `pointer` pada kontrol aktif, `not-allowed` pada kontrol nonaktif |
| `--focus` (atau `--focus=all`) | sampai 60 Tab dari awal halaman | cincin fokus kurang dari 2px, kontras cincin kurang dari 3:1, fokus tertutup elemen lain, fokus terjebak, tautan lompat tidak ada di kerangka aplikasi |
| `--reduced-motion` | emulasi `prefers-reduced-motion`; animasi yang masih berjalan | hanya spinner yang boleh bergerak |
| `--reduced-transparency` | emulasi `prefers-reduced-transparency` (lewat CDP) dan `--glass=mati`; elemen ber-`backdrop-filter` | tidak boleh ada yang tersisa dan latar harus buram |
| `--glass=penuh\|ringan\|mati` | menulis `omvi.glass` di localStorage sebelum halaman dimuat | (nilai tersimpan ditentukan `lib/glass-pref.ts`; sesuaikan bila berbeda) |
| `--cpu-throttle N` | perlambat CPU N kali (CDP) dan catat jumlah tugas panjang | dilaporkan, tidak ada ambang (biaya kaca: bandingkan Penuh dan Ringan) |
| `--cls` | CLS lab lewat PerformanceObserver | lebih dari 0,1 per halaman; ditulis "lab", bukan data lapangan |
| `--csp` (atau `--csp=prod`) | CSP produksi dari `infra/caddy/Caddyfile` ditempel ke respons dokumen; event pelanggaran dicatat | 0 pelanggaran |
| `--inject=error\|empty` | `error`: semua GET `/api/**` dijawab 500; `empty`: daftar dikosongkan | `error`: harus ada `role=alert` dan tombol "Coba lagi"; `empty`: tidak boleh galat atau kosong melompong, EmptyState dicari |
| `--clock` (atau `--clock=<ISO>`) | jam tetap (`context.clock.setFixedTime`); bawaan 2026-12-18T10:00:00+07:00 | untuk gambar yang bisa dibandingkan |
| `--block-external` | host selain `--base` dibatalkan; tile OSM diganti PNG kosong | peta tetap tergambar tanpa menghubungi dunia luar; otomatis aktif pada `--click=safe` (tab wa.me dan tile asli tidak pernah dimuat, asal yang diblokir dicatat sebagai bukti) |
| `--shots=full\|fold\|both\|none` | gambar penuh (viewport sementara diperbesar karena isi menggulir di `main`), layar pertama (`--fold`), keduanya atau tanpa gambar | - |
| `--dialogs` | buka dialog "Tambah/Buat/Ubah" (maks 3) dan laci menu di HP, ambil gambar; selagi dialog terbuka juga luapan lebar, ukuran sentuh (bersama `--tap`, layar sentuh) dan axe (bersama `--axe`) | dialog harus tertutup dengan Escape; luapan, target di bawah 44px dan pelanggaran axe di dalam dialog gagal (jenis `*-dialog`) |
| `--stub-live` | jawaban `/api/system/device-modes` palsu dengan satu OLT dan satu router LIVE | untuk melihat penanda LIVE tanpa mengubah pengaturan atau menyambung perangkat |
| `--stub-isolir` | jawaban `/api/public/isolir` "pelanggan dikenali" disusun dari `cek-tagihan` nyata | meniru pemanggil dari jaringan isolir (`:8082`) |
| `--only /a,/b` | batasi ke jalur berawalan itu (`/` hanya beranda) | - |
| `--concurrency N` | jumlah konteks paralel (bawaan 2) | - |
| `--no-fail` | kode keluar selalu 0 (untuk baseline) | - |

Keluaran di `--out`: `<role>/<viewport>/<halaman>.png` (dan `__fold`, `__dialogN`, `__laci`), `results.json`, `ringkasan.md`
(rekap per jenis isu, judul tidak unik, metrik lab, isu per halaman). Kode keluar 1 bila ada isu berat.

Catatan baca hasil:
- Temuan crawler berasal dari pemeriksaan nyata: periksa dulu apakah halaman memang bermasalah sebelum mengubah alat.
- "Peringatan" bukan kegagalan, tetapi harus ditinjau. Isu `info` (kaca-jumlah, axe-incomplete, inject) dicatat untuk laporan.
- Metrik CLS dan tugas panjang adalah ukuran LAB di mesin ini. Web Vitals lapangan: tidak diukur.
- Landmark: tidak ada lagi pengecualian untuk `landmark-footer`. `<main>` adalah wadah gulir dan `<footer>` di dalam
  `main`, `article`, `section`, `aside`, atau `nav` bukan landmark contentinfo, jadi pemeriksaan hanya menerima `<footer>` di
  luar elemen itu atau `[role=contentinfo]`. Di bawah 1024px kerangka staf memasang kaki `sr-only` (nama perusahaan dan versi
  build) di luar `<main>`, PWA teknisi memasang kaki `sr-only` setelah bilah tab, dan /login punya `<header>`, `<main>`, dan
  `<footer>` sendiri. Landmark nav di layar kecil: "Navigasi bilah atas" (tombol Buka menu dan tautan beranda). Peringatan
  `landmark-footer` dan `landmark-nav` harus nol di semua viewport.
- Mode landmark per dokumen (`crawl.mjs`): cetak tidak diperiksa; kerangka staf dan grup portal memakai "app" (banner, nav,
  footer); teknisi memakai "app" kecuali jalur `.../isi` (mode fokus form menyembunyikan bilah tab) yang memakai "public";
  grup publik memakai "public" (banner dan footer, tanpa nav); selain itu "main".
- Halaman yang ikut dirayapi sejak gerbang akhir: `/kuitansi/...` (A5 dan 58 mm) untuk peran kasir, `/portal/masuk` di
  halaman publik, serta `/portal/gangguan/<id>` (tiket "Aktif A" dan "Aktif B") dan `/portal/kuitansi/<id>` (kuitansi seed
  milik "Aktif B"; yang milik "Aktif A" dibatalkan sehingga tidak tampil di portal) di sesi portal masing-masing pelanggan.
  Sesi portal yang gagal dibuat tidak lagi menonaktifkan portal untuk sisa run: pekerjaan berikutnya mencoba lagi.
  Jawaban 400, 409 atau 422 untuk GET yang dipicu klik (mis. "Baca router" pada router seed tanpa kredensial API) tidak
  dihitung berat; dicatat sebagai isu `info` `jawaban-validasi-klik`. Penanda kosong (`emptyMarker`) mengenal "belum ada/tersedia/dibaca/diaktifkan/dipasang", "tidak ada",
  "kosong", dan "tidak ditemukan".
- Pemindaian kelas Tailwind: `styles.css` mengecualikan `apps/web/tools` dan berkas uji (`@source not`), karena fixture di
  sana memuat string kelas yang tidak boleh ikut menjadi CSS produksi dan memicu peringatan "Invalid state" saat build.
- Validator palet grafik (skill dataviz, `scripts/validate_palette.js`): `node validate_palette.js "#0071E3,#0D9488,#A21CAF"
  --mode light`. Hasil terakhir: semua lolos (lightness, chroma, CVD terburuk 13,6 deutan, lantai penglihatan normal 19,2,
  kontras terhadap putih). Lokasi skrip bergantung versi harness; cari dengan `Glob **/dataviz/**/validate_palette.js`.
  Tritan 4,5 dilaporkan dan dibenarkan oleh pola garis dan legenda (identitas seri tidak pernah warna saja).

## 4. Klik aman dan penutupan R-35

`--click=safe` (atau `--click`) mengklik kontrol di `main`, `nav`, `header` dan dialog. Permintaan non-GET ke `/api` SELALU diblokir selama klik,
jadi tidak ada data yang berubah. Perilaku per jenis:

- Tautan dalam situs: klik, harus berpindah tanpa 404 atau error boundary; lalu kembali ke halaman awal.
- Tautan luar (`https`, `mailto`, `tel`): hanya `href` diperiksa.
- Unduhan (`download` atau jalur `export`/`download`/`.csv`/`.xlsx`/`.pdf`): harus 200 dengan header `attachment`.
- Tab: `aria-selected="true"` setelah klik; perubahan URL dicatat.
- Pembuka dialog: dialog harus punya nama, tertutup dengan Escape, dan fokus kembali ke pembuka.
- Tindakan merusak (hapus, batalkan, void, isolir, reset dan sejenis): hanya sampai dialog konfirmasi lalu "Batal"/"Tutup".
  Bila permintaan tulis keluar tanpa konfirmasi, dicatat sebagai peringatan.
- Kirim formulir kosong: harus ada pesan validasi; bila tidak ada, peringatan.
- "Keluar" dilewati supaya sesi crawler tetap hidup (dicakup E2E 01).
- Kontrol tanpa efek yang teramati masuk daftar R-26 di `evidence.md`.

Keluaran: `evidence.json` (baris: role, viewport, halaman, lingkup, kontrol, status, efek) dan `evidence.md` (gagal, daftar R-26, peringatan, dilewati, rekap).
`--click-max N` membatasi kontrol per halaman (bawaan 40); kontrol nav dan header yang sama dicoba sekali per role dan viewport.

### Inventaris dan peta penutupan

```
node tools/qa/inventory.mjs --out <folder> --evidence <evidence.json,...> --check
```

`inventory.mjs` mendaftar setiap `Button`, `button`, `Link`, `a`, `Dialog`, `Tabs` dan elemen apa pun yang punya `onClick` di `apps/web/src`
(berkas, baris, jenis, label literal, props utama). Pada awal gelombang 7: 527 Button, 106 button, 106 Dialog, 91 Link, 50 a, 11 Tabs,
641 `onClick=` (jumlah elemen ikut mencakup `tr`, `div`, `PageHeader` dan lain-lain yang berisi `onClick`).

Kriteria penutupan: setiap entri harus terpetakan ke salah satu dari tiga hal, dan entri tanpa pemetaan = GAGAL (kode keluar 1 dengan `--check`):

1. baris bukti crawler: nama kontrol sama persis (otomatis dari `--evidence`), atau pemetaan manual role dan keadaan;
2. langkah E2E: label literal yang dipakai spec ditemukan otomatis (`berkas:baris`);
3. baris UAT pemilik bertanggal.

Pemetaan manual ada di `tools/qa/closure-map.json`, diisi oleh paket yang memiliki berkasnya:

```json
{
  "rules": [
    { "files": "apps/web/src/routes/kasir/**", "via": "crawler", "ref": "owner dan kasir, /kasir dan /kasir/riwayat, keadaan: pembayaran aktif dan dibatalkan" }
  ],
  "entries": {
    "apps/web/src/routes/kasir/history.tsx:212": { "via": "uat", "ref": "docs/uat/04-kasir.md#void", "date": "2026-12-20" }
  }
}
```

`rules` memetakan banyak berkas dengan pola glob dan WAJIB menulis `ref` (role dan keadaan yang mencapai kontrol); `entries` memetakan satu baris.
`via: "uat"` wajib punya `date`. Laporan `closure-report.md` ditulis ke `--out` (rekap per jenis, per cara pemetaan, daftar yang belum).

## 5. Keadaan bersyarat di seed

Kontrol yang hanya tampil pada keadaan tertentu butuh data yang mencapainya. `seed-qa.ts` menyiapkan (ID-nya ada di `states` pada `creds.json`):

| Keadaan | Data seed | Role dan halaman yang mencapainya |
| --- | --- | --- |
| WO di setiap status | draft, assigned, in_progress, submitted, validated, closed, cancelled, plus satu WO dikembalikan untuk revisi (status in_progress dengan catatan revisi) | owner, super_admin, admin: `/work-orders`, `/work-orders/validation`, detail; teknisi: `/teknisi/antrean` dan `/teknisi/wo/<id>`. Tidak ada status "rejected": menolak validasi = mengembalikan untuk revisi |
| Pembayaran dibatalkan (void) | satu pembayaran dibatalkan owner | kasir, owner: `/kasir/riwayat` |
| Transaksi kas "perlu dicek" | satu baris kas ditandai `needs_review` | owner, super_admin, admin, kasir: `/finance?tab=kas` |
| Tagihan online | pending, paid, expired, failed, review (simulator, sandbox) | owner, super_admin, admin, kasir: `/finance?tab=online` |
| Layanan isolir, ditangguhkan, berhenti | Pelanggan Contoh Isolir, Suspend, Berhenti | `/customers/<id>`, `/penagihan` |
| Alarm | aktif di tingkat critical, major, minor dan info; satu diakui (router); dua pulih | owner, super_admin, admin, noc: `/noc/alarms` |
| ODP penuh | ODP `QAAB 1.1.2.1.1` terisi 8 dari 8 port | `/topology`, pilih port saat membuat pelanggan |
| Batch hotspot dengan penjualan | batch 12 voucher; sebagian terjual langsung, tiga terjual lewat API ke reseller | owner, super_admin, admin, kasir: `/voucher-hotspot`, `/voucher-hotspot/cetak?batchId=...` |
| Inbox | cocok tunggal, ambigu dan tanpa kecocokan | `/inbox` |
| Outbox WhatsApp | tertahan, gagal, terkirim, manual | `/messages` |
| Tiket melewati SLA | dua tiket dengan `sla_due_at` di masa lalu | `/tickets` |
| Lead | satu terkonversi (menjadi PSB), satu ditolak, satu baru | admin: `/leads` |
| RAB | draf, menunggu persetujuan (diajukan admin), disetujui | `/inventory?tab=rab` |
| Koreksi jatuh tempo | satu layanan (Aktif B) digeser sehari oleh owner, tercatat di audit | owner, super_admin: profil pelanggan, bagian layanan |
| Logo perusahaan | PNG fiktif berwarna 96x32 | kuitansi A5 (berwarna) dan struk 58mm (hitam-putih), kartu portal |

Keadaan LIVE perangkat HANYA ada sebagai jawaban palsu di crawler (`--stub-live`). Tidak ada pengaturan yang diubah dan tidak ada perangkat yang disambung.

## 6. Perbandingan sebelum/sesudah

```
# "Sebelum": build dari commit gelombang 6 (dist disimpan), "sesudah": build wave-7; satu API, dua web (dua port)
node tools/qa/serve-dist.mjs --dist <dist-sebelum> --port <p1> --api http://127.0.0.1:<api> --api-origin <WEB_ORIGIN API>
node tools/qa/serve-dist.mjs --dist <dist-sesudah> --port <p2> --api http://127.0.0.1:<api> --api-origin <WEB_ORIGIN API>
node tools/qa/crawl.mjs --base http://localhost:<p1> --creds <creds.json> --out <qa-out>/sebelum --axe --tap --cursor --reduced-motion --cls --clock --block-external --csp --shots=both --dialogs --no-fail
node tools/qa/crawl.mjs --base http://localhost:<p2> ... --out <qa-out>/sesudah ...
node tools/qa/compare.mjs --before <qa-out>/sebelum --after <qa-out>/sesudah --out <qa-out>/perbandingan
```

API harus mengizinkan kedua asal web (`WEB_ORIGIN` berisi dua nilai dipisah koma). Untuk Penuh dan Ringan ulangi crawl dengan `--glass=penuh` dan `--glass=ringan`.
`compare.mjs` menulis `index.html` (filter role, viewport, jenis gambar, pencarian, dan rekap isu kedua sisi); skrip menolak `--out` di dalam repo.

## 7. Cetak

```
node tools/qa/print-pdf.mjs --base http://localhost:<port> --creds <creds.json> --out <folder>
```

Membuat `kuitansi-a5.pdf`, `struk-58mm.pdf` dan `voucher-a4.pdf` dengan `page.pdf()`, memeriksa di media print: teks netral (hitam atau abu-abu),
logo A5 tetap berwarna, logo 58mm hitam-putih, tidak ada `backdrop-filter`, tidak ada overflow, PDF sah. Pemeriksaan memakai gaya komputasi,
bukan analisis piksel PDF. Cetak ke printer A5 dan thermal 58mm sungguhan tetap masuk daftar UAT (bagian 9).

## 8. Pembaruan PWA

```
node tools/qa/pwa-update.mjs --old-dist <dist-lama> --new-dist <dist-baru> --api http://127.0.0.1:<api> --api-origin <WEB_ORIGIN API> --creds <creds.json> --port <port> --out <folder>
```

Build lama disajikan di `/teknisi`; setelah service worker aktif dan ada draf serta antrean di IndexedDB, build baru menggantikan. Diperiksa: bilah status
"Versi baru tersedia", tombol "Perbarui" memuat CSS baru, draf dan antrean selamat, chunk lazy `/finance` termuat. `--simulate-new` membuat build baru tiruan dari build
lama (hanya untuk menguji alat ini; laporan menandainya).

## 9. Daftar UAT manual ("belum diverifikasi di perangkat")

Tidak bisa dicek otomatis dan tetap di daftar UAT pemilik sampai dikonfirmasi:

- pemindai kamera di Chrome Android dan iPhone sungguhan;
- GPS (izin lokasi dan akurasi di lapangan);
- menggambar jalur kabel di peta dengan sentuhan;
- cetak sungguhan pada printer A5 dan thermal 58mm;
- pemasangan dan pembaruan PWA di layar utama perangkat;
- efek kaca di Android kelas bawah (jank, baterai).

## 10. Riwayat: QA gelombang 5

Putaran pertama (desktop 1366x768 dan HP 390x844, 7 role) menemukan dan memperbaiki: grafik dashboard melebar di HP, status pelanggan tersembunyi di HP,
header Inbox terpotong, akun kas dan filter Buku Kas terpotong di HP, galat 4xx diulang otomatis, pesan galat jaringan berbahasa Inggris, halaman "Gagal memuat data"
untuk 403, field tanpa label, lembar cetak voucher tanpa batch memanggil API, panel peta menutupi peta di HP. Semuanya sudah diperbaiki; sisa catatan:

- Bundel utama `app-main` besar (rute Pelanggan, Work Order, Lead, Tiket, Inbox, Topologi, Router, Pengaturan dimuat langsung); bisa dipisah dengan `lazyRouteComponent`.
- `/teknisi` memuat bundel aplikasi lengkap sebelum di-cache service worker.
- Header `/cek-tagihan` memakai nama generik sampai pelanggan mencari ID (agar halaman tidak membuka data tanpa input).
- Menu "Pegawai & Akses", "Template Pesan" dan "Pengaturan" disembunyikan untuk kasir, sales dan teknisi (keputusan owner #130/#153).
- Lembar cetak voucher selebar A4 (194 mm); di HP digulir ke samping, cetak dari desktop.
- Poller NOC dan Status Server menampilkan keadaan kosong pada database QA (poller nonaktif); tampilan dengan data poller sungguhan baru bisa dicek setelah perangkat tersambung.
