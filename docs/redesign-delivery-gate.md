# Laporan Delivery Gate antislop: redesain tampilan gelombang 7

**Putusan akhir (25 Desember 2026): lulus dengan satu pengecualian yang diterima owner.** Pada pemeriksaan agen di
`ad1b69a` ada tiga item FAIL (R-40 bundel jalur publik, Blok 3 "keluaran konsisten dengan dial", dan dokumen rencana
9.6). Owner memutuskan menerima kenaikan bobot jalur publik (R-40, pertanyaan #175), jadi R-40 tetap tercatat sebagai
angka yang melewati batas +5%, tetapi berstatus pengecualian owner, bukan PASS. Dua item lain ditutup dengan penyuntingan
dokumen (bagian 1, "Penutupan"). Semua item lain PASS atau N/A, dengan catatan minor yang tercantum di bagian 12.

Dokumen ini adalah **Full report** antislop (empat blok, satu baris per item) sesuai rencana bagian 9.5. Hanya teks:
tanpa tangkapan layar, PDF, atau data nyata. Folder `D:/Projects/OMVI-qa-out/gate` adalah folder lokal di mesin owner
dan tidak ada di repo.

## 0. Identitas laporan

| Hal | Isi |
|---|---|
| Cabang dan kepala yang diuji | `wave-7`, komit `ad1b69a` (id build `ad1b69a992`). `main` masih di `9cd35ad` (penutup gelombang 6) |
| Tanggal | 25 Desember 2026 (putaran ulang gerbang dijalankan 24 sampai 25 Desember 2026; putaran pertama 19 Desember 2026) |
| Ruang lingkup | 257 komit di depan `main` (244 bukan merge), 423 berkas berubah (42.539 baris ditambah, 15.263 dihapus) |
| Arah desain | `DESIGN.md` milik owner (tidak di-commit, dibaca apa adanya) lewat filter antislop mode DURING |
| Dasar | antislop Delivery Gate (Full report), rencana gelombang 7 bagian 9.1 sampai 9.6 (berkas rencana ada di luar repo), [docs/design-system.md](design-system.md), [docs/qa-tampilan.md](qa-tampilan.md) |
| CI pada `ad1b69a` | Run `51670966322` (workflow_dispatch), success: Typecheck, tes & build; E2E (Playwright); Image Docker & stack produksi; Pindai rahasia (gitleaks). Run `51667794503` pada kepala yang sama juga success |
| Catatan untuk langkah merge | `origin/main` kini di `e7c2a6a` (dua komit lisensi, 20 Desember 2026) yang belum ada di `wave-7`; gabungkan dengan memperhitungkannya |

Riwayat kepala yang diperiksa: `14790b9` (7b selesai), `ae80b73` (Finalize 7b), `3852c77` (lingkungan QA), `5bda19a`
(Fix 1), `1b91eba` (perbaikan putaran 1), `ad1b69a` (perbaikan putaran 2). Semua angka di bawah yang menyebut "kepala
uji" diukur ulang di `ad1b69a`, bukan dibawa dari putaran sebelumnya. Bukti dari kepala lebih lama disebut dengan kepalanya.

## 1. Putusan dan item FAIL

| # | Item | Penyebab | Bukti | Langkah yang menutup |
|---|---|---|---|---|
| 1 | Blok 1, **R-40** (bundel jalur publik, rencana 9.1 "Bundle") | Semua 8 pemeriksaan jalur publik melewati batas +5% terhadap gelombang 6 | `prod-check.mjs --baseline` keluar 1. JS `/login` +9,3% (1.136.552 menjadi 1.241.935 B), `/isolir` dan `/cek-tagihan` +9,6% (283.149 menjadi 310.342 B), `/portal` +11,3% (317.122 menjadi 352.904 B), CSS +20,1% di keempatnya (59.552 menjadi 71.524 B). Gzip: `/login` JS +11,4% dan CSS +21,7%, `/isolir` JS +10,6%, `/portal` JS +12,9%. Sebelum perbaikan gerbang angkanya +16,9% sampai +26%, jadi turun tetapi belum di bawah batas | Keputusan owner untuk pertanyaan #175 di [ROADMAP](../ROADMAP.md) (terima ambang baru dan catat di [docs/performa.md](performa.md)), atau pisahkan stylesheet publik dan pangkas JS publik, lalu ukur ulang |
| 2 | Blok 3, "keluaran konsisten dengan dial" | Baris Design Read NOC menyebut MOTION 1 dijaga karena alarm baru "berlabel Baru" sebagai pengganti gerak. Label itu tidak ada di kode | V4-19, [docs/design-system.md](design-system.md) bagian 9. Dial itu sendiri konsisten (tanpa denyut, tanpa grafik beranimasi) | Hapus kalimat dalam kurung itu, atau tambahkan tag "Baru" dari data nyata pada baris alarm |
| 3 | **Dokumen rencana 9.6** (kata warna dan posisi, angka harus sama dengan UI) | Lima ketidakcocokan antara `docs/design-system.md` dan kode (V4-19 sampai V4-23, bagian 11) | Pemeriksaan v4 di `ad1b69a`: 82 kemunculan di luar design-system.md dan 30 di dalamnya, masing-masing dicek ke kode | Sunting dokumen sesuai bagian 11 |

Tabel di atas adalah temuan agen verifikasi di `ad1b69a` dan tidak diubah.

**Penutupan (25 Desember 2026, sesi utama setelah laporan ini pertama ditulis)**

| # | Item | Penutupan | Cara diperiksa |
|---|---|---|---|
| 1 | R-40 bundel jalur publik | **Pengecualian owner**: kenaikan JS +9,3% sampai +11,3% dan CSS +20,1% diterima (#175, 25 Desember 2026). Angka tidak berubah dan tetap melewati batas +5% terhadap gelombang 6; stylesheet publik tidak dipisah. Dicatat di [docs/performa.md](performa.md) | Keputusan owner, bukan pengukuran ulang |
| 2 | Blok 3, keluaran konsisten dengan dial | Kalimat "alarm baru berlabel Baru" dihapus dari Design Read NOC. Alarm aktif dikenali dari lencana jumlah di menu dan kolom lama alarm; label "Baru" tidak dibangun karena dial MOTION 1 dijaga tanpa penanda tambahan | Suntingan dokumen oleh sesi utama; kode tidak berubah. Belum diverifikasi ulang oleh agen v4 |
| 3 | Dokumen rencana 9.6 (V4-19 sampai V4-23) | V4-19 lihat nomor 2. V4-20: chip LIVE tetap satu-satunya chip mode merah padat, dan tag tingkat Kritis disebut sebagai satu-satunya tag gangguan berisi penuh (dokumen dan komentar `lib/status.ts`). V4-21: pengecualian ketiga huruf kapital untuk nama modul tetap. V4-22: salinan UI "lewat Cloudflare lalu Nginx Proxy Manager" menggantikan panah teks. V4-23: lebar form "720 sampai 768px" | Suntingan tangan oleh sesi utama; satu-satunya perubahan kode adalah komentar dan satu kalimat di kartu gateway pembayaran. Tes web dan CI dijalankan setelahnya (lihat ROADMAP). Belum diverifikasi ulang oleh agen v4 |

Catatan kejujuran: nomor 2 dan 3 ditutup tanpa putaran verifikasi agen v4 yang baru. Yang dijalankan hanya penjaga tes web
dan CI atas kepala penutupan.

## 2. Design Read dan dial per permukaan

Sumber: [docs/design-system.md](design-system.md) bagian 9 (cermin rencana bagian 1). Dial: ENERGY / RHYTHM / MOTION.

| Permukaan | Design Read singkat | Dial | Alasan satu baris |
|---|---|---|---|
| ERP staf (39 rute di AppShell) | Back-office padat untuk owner, super admin, admin/CS, kasir, sales, NOC. Bahasa terang system-ui DESIGN.md, kaca di lapisan navigasi dan kontrol, lapisan isi padat | E1 / R2 / M1 | Entri data berulang butuh layar tenang tempat hanya status dan aksi berikut yang menonjol; komposisi halaman sengaja beda (daftar, detail, form, kasir, buku kas, pengaturan); DESIGN.md menetapkan 0,15 detik |
| Konsol NOC | Konsol pantau dan tulis perangkat, dipindai berjam-jam; status jaringan elemen terkeras | E2 / R1 / M1 | Gangguan terlihat sekilas; grid tetap; tanpa denyut dan tanpa grafik beranimasi |
| PWA teknisi | Alat lapangan luring satu tangan di luar ruangan, HP Android murah; kaca hanya di bilah tab, bawaan Ringan | E1 / R1 / M1 | Perhatian teknisi di tiang, bukan layar; kartu dan langkah seragam; gerak memakan baterai |
| Portal pelanggan dan publik | Layanan mandiri tagihan; jumlah tagihan satu-satunya titik fokus | E2 / R1 / M1 (isolir E1) | Terasa halaman ISP sendiri tanpa pemasaran; isolir E1 supaya tanpa banjir merah; publik hanya kaca CSS |
| Cetak (kuitansi A5, struk 58 mm, voucher A4, rekap setoran) | Bukti bayar dan voucher untuk printer laser dan termal | E1 / R1 / M1 | Hitam dan abu karena termal 1-bit; logo A5 berwarna, logo 58 mm grayscale; tanpa kaca |

Dua tempat pembaca tidak sepakat: ENERGY NOC dipilih 2 karena status harus keras; MOTION 1 di semua permukaan karena
DESIGN.md menetapkan 0,15 detik dan tidak ada yang butuh koreografi. Design Read dideklarasikan sebelum pembangunan
(rencana bagian 1) dan dicatat di design-system.md.

## 3. Keputusan owner dan override yang tercatat (R-37)

Jawaban A1 sampai A4 (17 Desember 2026) dikutip apa adanya di [docs/design-system.md](design-system.md) bagian 5 dan di
ROADMAP (W7-A1 sampai W7-A4). Q1 sampai Q6 disetujui semuanya sesuai rekomendasi pada 18 Desember 2026 (W7-Q1 sampai
W7-Q6).

| Kode | Keputusan | Aturan yang tersentuh |
|---|---|---|
| A1 | Kontras aksen diserahkan ke desainer ("atur seenak mungkin"): isian tombol #0071E3, #0A84FF hanya aksen non-teks, tepi kontrol minimal 3:1 | R-25 |
| A2 | Kaca ala Apple dipakai luas lewat model liquidglass, hanya di lapisan navigasi dan kontrol; lapisan isi padat | **Override R-10** (batas dosis 1 sampai 2 elemen), R-30 |
| A3 | Tema terang saja; mode gelap tidak dikerjakan dulu | **R-21 dan R-34 tidak berlaku** (N/A) |
| A4 | Logo prototipe "OMVI NET" dibuat atas permintaan, bisa diganti lewat unggah logo di Pengaturan | **R-23** terpenuhi |
| Q1 | Teks 16px di PWA teknisi dan portal, menu samping 14px, judul 20px di halaman kerja padat dan 32px di detail, portal, publik | R-06 |
| Q2 | Warna status merah/kuning dengan glyph, biru hanya aksi, ungu bukan status, isolir abu tua bergembok, grafik biru/teal/magenta | R-29 |
| Q3 | Bilah bawah portal di HP; Pengaturan delapan bagian dengan daftar isi | R-05 |
| Q4 | Penanda merah "LIVE" di bagian atas untuk admin dan NOC | R-36 (penanda tidak boleh mengklaim mode yang salah) |
| Q5 | Portal bisa dipasang sebagai aplikasi "OMVI NET" dengan ikon prototipe | R-23 |
| Q6 | Kotak "Perlu tindakan" di dashboard dan pita "Kondisi jaringan" di NOC | R-17 (angka dari data nyata) |

Pertanyaan pembangun (7a, 7b-1, 7b-2) tidak ada di tabel ini: yang masih terbuka diberi nomor #177 sampai #191 di
ROADMAP, yang sudah terjawab oleh pekerjaan berikutnya didaftar di sana sebagai terjawab.

## 4. Sumber bukti dan cara membacanya

| Kunci | Isi | Kepala | Hasil |
|---|---|---|---|
| Finalize 7b | Badge, ratchet kelas lama, em dash ROADMAP, kit Dialog, `notice.tsx`, peta penutupan 7b-1 | `ae80b73` | Selesai; CI run `50398854634` success |
| Lingkungan QA | Dua build (sebelum `9cd35ad`, sesudah), templat database `omvi_w7_qa`, seed sintetis, 12 dari 12 kombinasi tingkat dan keadaan alarm | `3852c77` | Selesai; CI run `50400907752` success |
| Penutupan R-35, tujuh kelompok | Customers 44, Finance 80, Inventory 73, Network 50, Workflow 55, Cashier 57, Shell 51 (total 410 entri belum terpetakan) | `ae80b73` | 409 terpetakan ke bukti peramban; 1 (SHELL-01) ditemukan tanpa efek lalu diperbaiki dan diverifikasi di peramban |
| Audit R-33 | 37 hunk dari 7 komit 7b-1 ditinjau dengan tangan | `14790b9` | 8 temuan minor, semua diperbaiki atau dicatat (bagian 7.2) |
| Fix 1 | 56 temuan penutupan, 7 dari audit R-33 dan 7 temuan alat QA | `5bda19a` | Semua diperbaiki; CI run `50423420398` success |
| gate-v1 (tes, E2E, penjaga statis, privasi, CI) | Putaran 3 | `ad1b69a` | PASS, 3 temuan minor |
| gate-v2a (crawler rute kantor, 7 peran staf) | Putaran 2 | `ad1b69a` | PASS, 3 temuan minor |
| gate-v2b (rute jaringan, lapangan, publik, portal) | Putaran 2 | `ad1b69a` | PASS, 6 temuan minor |
| gate-v3 (sebelum/sesudah, cetak, PWA, bundel, kaca) | Putaran 2 | `ad1b69a` | **FAIL** (R-40), 8 temuan minor |
| gate-v4 (audit statis blok 1 sampai 4 dan dokumen 9.6) | Putaran 2 | `ad1b69a` | **FAIL** (dial NOC, dokumen 9.6), 5 temuan minor |
| Penyusun laporan (langkah ini) | Menjalankan ulang `inventory.mjs --check` secara statis di `ad1b69a`; membaca semua laporan agen | `ad1b69a` | Bagian 7.1 |

Aturan gabungan: bila beberapa kelompok melaporkan item yang sama, item itu FAIL jika salah satu melaporkan FAIL atau
NOT_RUN yang wajib. Putusan tidak pernah dinaikkan. Semua angka kinerja adalah angka lab; **Web Vitals lapangan tidak
diukur**.

## 5. Pemeriksaan otomatis rencana 9.1

| Pemeriksaan | Hasil | Bukti |
|---|---|---|
| Pasangan token, aturan ink-muted, teks di kaca | PASS | `styles.contrast.test.ts` 61/61 |
| Paritas palet | PASS | `palette.test.ts` 38/38 |
| Palet data-viz (`validate_palette.js`) | PASS | Semua lolos, CVD terburuk berdekatan 13,6 (deutan), lantai penglihatan normal 19,2, semua seri minimal 3:1 |
| Em dash (`emdash-guard.test.ts`) | PASS | 3/3; cakupan memuat `docs/**`, `README.md`, `ROADMAP.md` |
| Dialog bawaan peramban, zxing CSP | PASS | `native-dialog-guard` 3/3, `zxing-csp` 1/1 |
| axe | PASS | 0 pelanggaran serius atau kritis (bagian 6, R-25) |
| Overflow di 360 dan 390 | PASS | 0 (bagian 6, R-03) |
| Ukuran sentuh | PASS | 0 kegagalan |
| Kursor | PASS | 0 kegagalan di R1 dan R2 (v2a dan v2b) |
| Papan ketik dan fokus | PASS | 0 masalah pada 85.876 tab stop (v2a) dan 16.074 tab stop (v2b) |
| Gerak dan transparansi dikurangi | PASS | 0 animasi berjalan selain spinner; kaca padat di mode Mati |
| Keadaan R-27 (`--inject`) | PASS | Galat dan kosong tampil di setiap tampilan data (bagian 6, R-27) |
| CLS lab | PASS | Tidak ada halaman di atas 0,1 (bagian 6, R-40). Angka lab |
| Biaya kaca (CPU 4x lebih lambat, Penuh lawan Ringan) | PASS | Jumlah tugas panjang dilaporkan; tanpa klaim yang tidak diukur (bagian 8, R-10) |
| CSP produksi | PASS | 0 pelanggaran di semua putaran crawler; E2E spec 13 hijau |
| Alur bisnis E2E 01 sampai 14 | PASS dengan catatan | CI: 39 lulus. Lokal tiga putaran penuh: satu bersih (39 lulus), dua gagal satu spec karena balapan tes yang sama dan lulus saat diulang (bagian 12, gate-v1-r3-F01) |
| **Bundel (`prod-check.mjs`)** | **FAIL** | Bagian 1, nomor 1 |
| Cetak (`print-pdf.mjs`) | PASS | A5, 58 mm, A4: satu halaman tiap dokumen, tanpa isu |
| Pembaruan PWA (`pwa-update.mjs`) | PASS | 6 dari 6 (lab). Pemasangan di perangkat sungguhan belum diverifikasi |
| Typecheck | PASS | `pnpm -r --workspace-concurrency=1 typecheck` keluar 0, 14 proyek tsc |
| Tes unit dan integrasi | PASS | 13 paket, 260 berkas, 3.446 dari 3.446 lulus, 0 timeout |
| Build web | PASS | Berkas identik byte demi byte dengan build acuan (kecuali sourcemap); 0 peringatan "Invalid state" |
| Pindai rahasia (gitleaks v8.30.1) | PASS | `main..wave-7` 244 komit dan seluruh riwayat 750 komit: tidak ada kebocoran; job CI 755 komit juga bersih |

## 6. Blok 1: Hard Gate (semua jawaban harus "tidak")

- **R-02 (em dash)**: PASS. `emdash-guard.test.ts` 3/3. Pindai byte `e2 80 94` atas semua berkas terlacak: hanya
  `apps/web/src/vendor/liquidglass/*.js` (11 baris, kode pustaka pihak ketiga yang dikecualikan penjaga) dan 3 berkas
  skrip migrasi (`scripts/migrate-sheets/src`, satu baris tiap berkas) yang sudah ada di `main` dan di luar cakupan penjaga. ROADMAP.md, README.md, `docs/` nol. Pesan komit
  `main..wave-7`: nol. Berkas laporan ini juga dipindai sebelum dikomit.
- **R-03 (responsif)**: PASS. Overflow `documentElement` dan `main` di 360 dan 390: 0 pada 8.061 muatan crawler rute kantor
  (v2a) dan 0 pada 2.325 kunjungan, 156 suplemen dan 105 lain-lain (v2b), 0 pada 1.885 halaman kali 5 ukuran layar di
  perbandingan sebelum/sesudah (v3; gelombang 6 punya 720 ditambah 442 kegagalan ukuran sentuh). Target sentuh 44px
  (48px di PWA) dengan sentuhan: 0 kegagalan pada 2.536 muatan HP (v2a) dan pada 186 kunjungan sentuh per putaran (v2b);
  dialog 497 + 160 + 122 + 12 dibuka dan dicek overflow, sentuh, dan axe: 0 masalah. Tabrakan teks: 0 pada 62 halaman
  di 360 dan 390. Catatan minor kosmetik: placeholder pencarian terpotong 1 sampai 3 huruf di 390 (label terlihat di
  atas isian) dan chip saran ODP membungkus dua baris di 360 (bagian 12).
- **R-17 (angka dan statistik)**: PASS. 94 pemakaian `Stat`, `KeyFigure`, `StatRow` semuanya terikat ke kolom kueri; tidak
  ada angka literal di JSX; satu-satunya angka tetap adalah jendela waktu nyata ("24 jam terakhir", "30 menit").
- **R-18 (testimoni)**: PASS. 0 testimoni, lorem, TODO/FIXME, "segera hadir", nama contoh orang, tautan hantu
  (`href="#"`), bar logo, atau bagian tim di `apps/web/src` dan `index.html`.
- **R-23 (aset visual)**: PASS. Aset yang dibuat hanya logo prototipe A4 dan render ikonnya (`favicon.svg`, `icon-192.png`,
  `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `portal.webmanifest`, komponen `brand/`, endpoint logo
  publik, kartu logo di Pengaturan). Berkas biner di diff: empat PNG itu dan `pnpm-lock.yaml`. Tidak ada avatar, foto,
  ilustrasi, atau item menu baru.
- **R-24 (navigasi)**: PASS. 30 dari 30 item `NAV_ICONS` cocok dengan rute di `router.tsx` (v4). Item menu utama diklik
  per peran: 680 klik, 0 bermasalah, tanpa 404, tanpa error boundary, tanpa keadaan terlarang (v2a). Tautan nav dan
  header yang diikuti di tablet, desktop, dan lebar: owner 32, super admin 29, admin 29, NOC 23, kasir 13, sales 7,
  teknisi 12, portal 6, semuanya ok (v2b). Laci HP dan sidebar desktop memuat tautan yang sama.
- **R-25 (kontras)**: PASS. `styles.contrast.test.ts` 61/61, `palette.test.ts` 38/38, validator palet grafik lolos. axe
  wcag2a/2aa/21aa/22aa: 0 pelanggaran serius atau kritis pada 6.476 audit halaman dan 497 dialog (v2a); 0 pelanggaran
  dengan dampak apa pun pada 2.325 + 156 + 105 kunjungan, 160 + 122 + 12 dialog (v2b); E2E spec 14 dengan
  `E2E_AXE_STRICT=1` 8/8 di tiga putaran lokal. Hasil axe "incomplete" untuk kontras ditinjau ulang dengan komposit
  latar: 456 muatan, 15.262 simpul, 0 pelanggaran; teks di kaca di atas hitam (kasus terburuk) paling rendah 4,70 sampai
  4,71, 12.036 simpul teks kaca, 0 di bawah 4,5 (v2a); 855 simpul dan 553 elemen komposit, minimum 4,70 (v2b). **Tidak
  diukur**: kontras teks di atas ubin OSM sungguhan di belakang kaca peta (di lab ubin diganti gambar datar).
- **R-26 (kontrol bermakna)**: PASS. `--click=safe` pada rute kantor: 10.937 baris kontrol, 10.639 ok dengan efek teramati,
  0 gagal, 0 peringatan, 0 tanpa efek, 298 dilewati crawler (di antaranya 284 kontrol hilang setelah aksi sebelumnya, 5
  tidak bisa diklik dalam 3 detik, 1 "Keluar" sengaja), 297 yang bukan "Keluar" dijalankan ulang di muatan baru: 98
  eksekusi semua ok.
  Rute jaringan, lapangan, publik: 2.789 ok dari 2.938 baris, 0 gagal, 149 dilewati (13 kontrol unik) yang semuanya
  diklik terpisah dengan efek teramati (50 dari 50). Lebar (1440) untuk owner, kasir, NOC: 1.295 ok dari 1.382, 86 dilewati
  tidak dijalankan ulang. Crawler tidak pernah mengirim tulis ke server (non-GET selalu diblokir). Lihat R-35.
- **R-27 (loading, kosong, galat)**: PASS. `--inject=error` rute kantor (1.585 muatan): ErrorState `role=alert` dengan "Coba
  lagi" di 1.175, ForbiddenState 285, tanpa kueri yang bisa disuntik 125, 0 error boundary, 0 halaman kosong. Rute
  jaringan, lapangan, publik (465 kunjungan): semua tampilan data punya ErrorState, 0 kegagalan. `--inject=empty`:
  EmptyState 1.139 (kantor) dan 300 (jaringan), 0 peringatan di kantor; 110 peringatan "EmptyState tidak terdeteksi"
  di jaringan semuanya tampilan satu catatan, tidak ada yang kosong, satu celah nyata minor (M7). Tiga halaman detail
  (lead, WO, tiket): keadaan galat 40 dari 40 punya satu h1 dan "Coba lagi". Tidak diamati di peramban: EmptyState
  `/go-live` (tidak terjangkau dengan data seed, hanya diverifikasi di kode dan unit).
- **R-28 (FAQ)**: PASS. `docs/panduan/faq.md`: 26 pertanyaan khusus produk dalam 7 kelompok (NIK/KTP, password PPPoE,
  WhatsApp "Ditahan", waktu isolir, FASUM, dry-run, ambang redaman, konflik WO), masing-masing dari tugas peran nyata.
- **R-32 (papan ketik)**: PASS. `--focus=all`: 85.876 tab stop (v2a) dan 16.074 (v2b), 0 halaman tanpa cincin, 0 cincin di
  bawah 2px atau 3:1, 0 tertutup, 0 jebakan; tautan lompat ada di 1.375 dari 1.375 muatan dan Enter memindahkan fokus ke
  `main` di 1.375 dari 1.375; Escape menutup 84 dari 84 dialog dan laci, fokus kembali ke pembuka pada 81 dari 81, dan
  782 dari 782 pembuka dialog di v2b; 160 dialog crawler dan 122 dialog sapuan tertutup dengan Escape. Semua temuan
  "fokus jatuh ke `body`" dari penutupan R-35 (kelompok WF, C5, C1, C3, GC2, C6) diperbaiki di Fix 1.
- **R-33 (tanpa penambalan lewat skrip)**: PASS dengan pengungkapan. Bagian 7.2.
- **R-34 (tema)**: N/A. Tema terang saja atas keputusan owner A3; tidak ada `dark:` atau `prefers-color-scheme` di
  `apps/web/src`; `color-scheme: light`.
- **R-35 (verifikasi sebelum kirim)**: PASS dengan catatan. Bagian 7.1.
- **R-36 (klaim palsu)**: PASS. "terenkripsi" dan "AES-256-GCM" (kartu gateway, router, langganan) didukung
  `packages/db/src/secrets.ts` (`aes-256-gcm`). Angka bundel di docs/performa.md diberi label lab, tanpa kompresi, dan
  "gzip dan Web Vitals lapangan tidak diukur". Tidak ada klaim uptime, SLA, sertifikasi, atau "terbaik/tercepat".
- **R-37 (arah desain)**: PASS. DESIGN.md dimuat; A1 sampai A4 dan Q1 sampai Q6 dicatat (bagian 3); Design Read dan dial
  per permukaan dideklarasikan (bagian 2). Pengaturan punya tepat 8 bagian sesuai Q3.
- **R-38 (konten nyata)**: PASS. Placeholder input berupa petunjuk format atau contoh "mis." (ZTEG00000001, -20.5,
  koordinat gaya Monas), tidak disajikan sebagai data; tidak ada larik tiruan yang dirender sebagai isi. Pindai privasi
  42.539 baris tambahan: tidak ada nama, IP (hanya 127.0.0.1, 192.0.2.x, 198.51.100.x, 203.0.113.x), koordinat (hanya
  Monas), Plus Code, chat id, atau rekening nyata. Dua kemunculan nama host `drive.google.com` di `closure-map.json`
  adalah deskripsi lampiran sintetis tanpa id berkas.
- **R-39 (semantik dan afordans)**: PASS dengan dua catatan minor. Statis: aturan kursor di `@layer base`, viewport tanpa
  `user-scalable` atau `maximum-scale`, `<html lang="id">`, judul bertumpuk di setiap halaman, 743 elemen tombol/tautan
  tanpa satu pun tanpa nama, alt di 8 `img`, 492 kontrol formulir berlabel terlihat, gerak berkurang dan transparansi
  berkurang di CSS dasar. Runtime (pohon aksesibilitas, 1.375 muatan): banner, navigasi, main, contentinfo di 1.375 dari
  1.375, tepat satu h1 dan `lang=id` di 1.375, judul kosong 0; 115 baris landmark di PWA, portal, publik, kerangka staf: 0
  masalah (v2b); 0 peringatan landmark di semua putaran kecuali satu muatan sementara. Minor: keadaan memuat halaman
  detail lead/WO/tiket belum punya h1 (V2A-LOAD-H1) dan cangkang boot sebelum `/api/me` menjawab belum punya landmark
  (V2A-BOOT-01, satu muatan dari 8.061, tiga ulangan tunggal bersih).
- **R-40 (kinerja)**: **FAIL, diterima owner sebagai pengecualian (#175, 25 Desember 2026)**. Bundel jalur publik melewati batas +5% (bagian 1, nomor 1). Bagian lain lulus: semua `img` dan
  `video` punya `width` dan `height` (peringatan "gambar tanpa ukuran" 1.112 halaman di gelombang 6 menjadi 0; 102
  `img` di 105 kunjungan lain-lain tanpa satu pun tanpa ukuran); kotak logo kuitansi tetap; tidak ada skrip atau
  stylesheet pihak ketiga di `index.html`, satu-satunya sumber pihak ketiga adalah ubin OSM (gambar). CLS lab di bawah
  0,1 pada semua halaman: terburuk 0,085 (v2a, 6.476 muatan), 0,095 (v2b, `/network/reconciliation`, sisa ruang 0,005),
  0,087 sampai 0,094 (v3, 1.885 halaman; 0,094 dijalankan ulang tunggal dua kali menjadi 0,071). **Web Vitals lapangan: tidak
  diukur.**

## 7. R-35 dan R-33 secara rinci

### 7.1 R-35: verifikasi dan rangkuman klik

Daftar klik per elemen adalah [tools/qa/closure-map.json](../tools/qa/closure-map.json) (861 kunci, tiap kunci
`file:baris` dengan `via` dan `ref`) beserta berkas bukti yang disebut `ref`-nya. Ini rangkuman yang dihitung ulang
oleh `node tools/qa/inventory.mjs --check` di `ad1b69a` dengan 24 berkas bukti peramban (laporan:
`D:/Projects/OMVI-qa-out/gate/report/inv/closure-report.md`, keluar 0, "LULUS: semua entri terpetakan").

| Ukuran | Jumlah |
|---|---|
| Total entri inventaris (elemen interaktif JSX di `apps/web/src`) | 909 (489 Button, 104 Link, 102 Dialog, 94 button, 52 a, 11 Tabs, sisanya jenis lain; 589 `onClick`) |
| Terpetakan oleh crawler (bukti peramban) | 828 (47 cocok otomatis dari bukti, 781 lewat peta) |
| Terpetakan oleh E2E | 65 (47 lewat peta, 18 label spec cocok otomatis) |
| Terpetakan oleh baris UAT owner bertanggal | 16 (bagian 13; tanggal adalah tanggal baris, bukan tanggal UAT dijalankan) |
| **Belum terpetakan** | **0** |
| Kunci peta tanpa entri inventaris | 21 (kontrol yang sengaja dicatat walau tidak dipindai, mis. `onRetry` ErrorState dan baris atribut; bukan kegagalan) |

Penutupan terjadi dalam tiga lapis. (1) Peta 7b dari tiap paket. (2) Penutupan gerbang pada `ae80b73`: 410 entri belum
terpetakan dibagi ke tujuh kelompok dan masing-masing dibuktikan di peramban sungguhan (Chromium via Playwright, build
produksi, CSP produksi, perangkat tidak disentuh): 409 terpetakan ke bukti crawler; 1 entri (tombol "Coba tampilkan
lagi" di `route-states.tsx`) dibuktikan **tidak punya efek** dan dicatat sebagai temuan SHELL-01, lalu diperbaiki
(`55ed71e`) dan diverifikasi ulang di peramban (satu GET `/api/me` baru). Kelompok yang sama menemukan 56 temuan
(bagian 12 untuk yang masih terbuka); semuanya diperbaiki di Fix 1. (3) Penyesuaian baris peta setelah perubahan kode
(859 kunci di `5bda19a`, 860 di `1b91eba`, 861 di `0773824` dengan 41 kunci disesuaikan dengan tangan).

Bukti klik pada kepala uji, per kelompok:
- Rute kantor (v2a): 12.319 baris klik aman, 11.934 dengan efek teramati, 0 gagal, 0 tanpa efek (R-26).
- Rute jaringan, lapangan, publik, portal (v2b): 2.938 baris, 2.789 ok, 0 gagal, 0 tanpa efek, 149 dilewati lalu diklik
  terpisah 50 dari 50 ok; 782 pembuka dialog ditutup dengan Escape dan fokus kembali.
- Tab: 215 ok dengan `aria-selected` benar. Unduhan: 240 dengan header `attachment`. Tulis: 134 permintaan POST/PATCH
  diblokir dan terkonfirmasi diblokir.
- E2E 01 sampai 14: 39 tes (CI run `51670966322`: 39 lulus; satu putaran lokal bersih 39 lulus).
- Konsol: 0 galat konsol dan 0 pelanggaran CSP di semua putaran crawler.

Batas yang dicatat dengan jujur:
1. Bukti tiap entri berasal dari build `ae80b73` atau `3852c77` untuk 410 entri penutupan gerbang, lalu kode berubah di
   Fix 1 dan dua putaran perbaikan. Crawler dijalankan ulang penuh di `ad1b69a` (v2a, v2b, v3), jadi permukaan yang sama
   dicakup ulang, tetapi tiap baris peta tidak diklik ulang satu per satu di kepala akhir.
2. 16 kontrol hanya terpetakan ke baris UAT owner (bagian 13): perlu kamera, GPS, atau perangkat sungguhan, dan belum
   dijalankan.
3. Cakupan crawler: dialog yang dibuka dengan mengeklik baris data (mis. judul alarm) belum dibuka oleh `--dialogs`
   (ditutup oleh sapuan dialog tersendiri: 122 dialog, 24 detail alarm, semuanya lulus); 86 baris dilewati di lebar 1440
   tidak dijalankan ulang; tiga peran lain di lebar 1440 berjalan tanpa `--click=safe`.
4. Tampilan LIVE hanya diuji dengan jawaban API yang disamarkan; tidak ada setelan yang dinyalakan.
5. Dua jalur tidak teramati di peramban: EmptyState `/go-live` dan jalur info "jawaban validasi klik" di crawler (tidak
   terjangkau dengan data seed).
6. E2E lokal tidak stabil di mesin yang jenuh (gate-v1-r3-F01, bagian 12); CI hijau.

### 7.2 R-33: tanpa penambalan lewat skrip

Pengungkapan: pada 7b-1 integrator pertama kali memakai **penggantian string sebaris** untuk tujuh komit (`38fa2a4`,
`5bd18ee`, `9c11339`, `3abcb90`, `456c6db`, `77246bd`, `2f207af`). Cara itu melanggar R-33, jadi hasilnya diperiksa
penuh. Perbaikan:

1. Agen R-33 membaca **37 hunk** dari ketujuh komit pada `14790b9`, masing-masing di komitnya dan di kepala. Tidak ada
   penggantian tak sengaja di tempat lain, tidak ada JSX, `className`, atau string yang rusak, tidak ada tes yang
   dilemahkan, tidak ada em dash. `tsc --noEmit` keluar 0 dan 58 tes terkait lulus.
2. Delapan temuan minor, semua sisa penggantian string: impor ganda dari modul yang sama (R33-01, R33-02, R33-03),
   `openerRef` Dialog tidak direset setelah tutup normal (R33-04), komentar basi (R33-05, R33-06), kelas ganda yang
   menggandakan `scroll-pb-24` sehingga bidang berhenti sekitar 192px di atas tepi bawah (R33-07), dan kelas
   `pointer-coarse` mati (R33-08).
3. Diperbaiki **dengan tangan** (alat Edit): `02372fb` (R33-01 sampai R33-03), `c37d05c` (R33-04), `ec10109` (R33-06
   sampai R33-08). R33-05 dilewati karena berkas `return-focus.ts` sudah dihapus oleh `ab451d0`.
4. Pemindaian skrip atas diff `main...wave-7` (423 berkas): tidak ada codemod, `.patch`, `.orig`, atau skrip tambal di
   repo. Skrip yang ada hanya pustaka vendor liquidglass, generator aset `render-icons.mjs` (menulis ikon dari
   `mark.ts`), `tools/qa/*.mjs` (menulis laporan ke `--out`; `pwa-update.mjs` hanya mengubah salinan build di folder
   keluarannya), dan `infra/prod.sh` (hanya menambah `OMVI_BUILD_ID`).

Pengungkapan tambahan, berkas QA bukan sumber UI: pada perbaikan putaran 1 agen menginstal `tools/qa/closure-map.json`
(metadata JSON penutupan R-35, 859 kunci digeser barisnya) dengan menyalin berkas hasil skrip analisis baca-saja, dan
mencatatnya sendiri sebagai penyimpangan terhadap aturan "suntingan tangan". Pada perbaikan putaran 2, 41 kunci
disesuaikan dengan tangan. Berkas itu tidak berisi sumber, CSS, dokumen, atau tes.

## 8. Blok 2: Purpose-Gate (teknik boleh, alasan wajib tertulis)

- **R-01 (warna dan gradien)**: PASS. Satu-satunya `linear-gradient` adalah bayangan tepi gulir fungsional
  `.scroll-fade-x` dengan alasannya di komentar dan design-system.md; 0 gradien di tsx, svg, manifest; 0 kelas
  `from-`/`via-`/`bg-linear`. Tiga gradien dari rencana (login, publik, galeri lampiran) dihapus.
- **R-04 (ikon)**: PASS. 139 ikon lucide berbeda: 29 di `NAV_ICONS` dan 110 di `ICON_RELEVANCE` dengan satu kalimat alasan
  relevansi, 0 hilang, 0 usang, 0 alias terlarang; tanpa ikon sparkle, star, magic, zap, diamond, robot.
  `icon-registry-guard.test.ts` 6/6.
- **R-06 (tipografi)**: PASS. Huruf kapital hanya di cap cetak dan nomor seri; `tracking-wide` hanya di sana dan di kode
  mono; hanya tumpukan system-ui dan mono sistem; mono hanya untuk pengenal (201 baris, alasan di design-system.md).
  Catatan dokumen: V4-21 (bagian 11).
- **R-07 (latar berpola)**: PASS. 0 `repeating-*`, `background-image`, `bg-[url]`, kisi, atau titik di `apps/web/src`.
- **R-08 (panah)**: PASS. Ikon panah hanya untuk arah navigasi; panah teks hanya untuk perubahan nilai dari-ke, plus satu
  deskripsi rute (V4-22, minor). Tidak ada panah dekoratif di tombol.
- **R-09 (tag dan badge)**: PASS. 10 pemakaian `Badge` semuanya label non-status nyata (Bawaan, Kustom, Opsional, Disarankan,
  Internal, saluran, peran); 169 baris `StatusTag` membawa status nyata; nada `purple` dan `brand` dihapus.
- **R-10 (kaca)**: PASS di bawah **override owner A2** (batas dosis 1 sampai 2 elemen tidak berlaku; kaca hanya di lapisan
  navigasi dan kontrol, isi tetap padat). 16 titik `GlassSurface` (laci, sidebar, bilah atas, bilah aksi dan filter
  lengket, bingkai dialog, menu, segmented, tabs, bilah portal, header publik, panel peta, bilah tab teknisi); tidak ada
  `backdrop-blur` langsung di halaman. Pemindaian 32 sampel halaman di mode Penuh: 0 sampai 4 elemen kaca per halaman,
  tidak ada pada tabel, kartu isi, baris, atau formulir; isi dialog padat; cetak 0 `backdrop-filter`. Mode Mati dan
  transparansi dikurangi: 0 kegagalan (kaca padat) pada 465 kunjungan (v2b) dan 1.585 (v2a). Biaya kaca (lab, CPU 4x
  lebih lambat, HP 390x844, 5 ulangan, median): `/teknisi` muat 7 tugas panjang dan 1.048 ms TBT (Penuh) lawan 5 dan 863
  ms (Ringan); `/portal` 4 dan 168 lawan 3 dan 175; dashboard 7 dan 1.394 lawan 8 dan 1.812; peta 7 dan 2.012 lawan 6 dan
  1.949 (geser peta mendominasi di kedua mode). Angka lab, bukan data lapangan.
- **R-12 (bayangan)**: PASS. Hanya dua token: `shadow-raised` (16 baris) dan `shadow-floating` (14 baris); 0 utilitas
  `shadow-*` lain.
- **R-13 (glow)**: PASS. 0 glow, `drop-shadow`, atau filter `blur()` di `apps/web/src`; `backdrop-filter` hanya di CSS kaca
  dan toast.
- **R-14 (kartu fitur)**: PASS. `Stat` adalah baris biasa tanpa kotak ikon; `KeyFigure` paling banyak satu per layar;
  komposisi berbeda per peran (panel "Perlu tindakan", pita "Kondisi jaringan", persamaan buku kas, "Total bayar" kasir,
  laporan). 0 Card di dalam Card dari 63 Card.
- **R-19 (animasi)**: PASS. `transition-colors` 44, `transition-opacity` 5, `animate-spin` 6, `animate-pulse` 3 (kerangka);
  0 bounce, ping, atau koreografi skala; ECharts `animation: false`; `flyTo` menjadi `jumpTo` di bawah gerak berkurang;
  semua gerak berhenti di bawah `prefers-reduced-motion` kecuali spinner: 0 animasi berjalan pada 1.585 + 136 muatan.
- **R-22 (ilustrasi)**: PASS. Tidak ada berkas ilustrasi; `EmptyState` memakai ikon lucide `aria-hidden`; hanya 5 aset ikon
  di `apps/web/public`.

## 9. Blok 3: Liveliness (semua jawaban harus "ya")

- **Dial ditetapkan dan eksplisit (ENERGY / RHYTHM / MOTION)**: PASS. Bagian 2; design-system.md bagian 9.
- **Keluaran konsisten dengan dial**: **FAIL pada gate-v4, ditutup 25 Desember 2026 dengan menghapus klaim di dokumen
  (bagian 1, Penutupan; belum diverifikasi ulang agen)**. Dial itu sendiri dijaga di kode (tanpa denyut, tanpa grafik beranimasi,
  transisi tenang, 0 animasi bergerak pada 1.885 halaman dengan gerak berkurang, komposisi staf E1/R2, NOC E2/R1,
  teknisi E1/R1, portal E2/R1, isolir E1). Namun Design Read NOC menyatakan alarm baru diberi label "Baru" sebagai
  pengganti gerak, dan label itu tidak ada di kode (V4-19, bagian 11). Item ini FAIL sampai klaim itu dihapus atau
  label dibangun.
- **Satu titik fokus per layar**: PASS dengan dua catatan minor. Sampel sekitar 35 tangkapan sesudah (dari 5.095): dashboard
  "Perlu tindakan", `/customers` satu pil terisi, detail WO "Isi hasil kerja", `/noc` pita "Kondisi jaringan",
  `/finance?tab=kas` saldo akhir 32px, `/portal` BillCard, `/isolir` jumlah plus "Belum dibayar", `/map` kanvas. Minor: kasir
  desktop 1366x768 tombol "Proses" di bawah lipatan (y 865 dari 768; di HP ada di bilah kaca lengket, di 1440x900
  terlihat), detail pelanggan masih tiga pil (hanya "Bayar" terisi).
- **Ruang kosong struktural**: PASS. Lorong kosong kiri `/noc/alarms` dihapus (lencana mulai di x=289, baris di x=273,
  padding 16px, lorong hanya bila ada baris anak); persamaan buku kas di 360 berselang sel; `/customers/new`,
  `/settings`, `/laporan` memisahkan bagian dengan ruang dan h2.
- **Satu aksen yang disengaja**: PASS. Pemindaian 40 sampel halaman dan ukuran layar: 81 pemakaian #0A84FF, 0 sebagai teks
  (6 "ownText" semuanya garis bawah hop terakhir Jalur serat), selebihnya goresan ikon menu aktif, cincin fokus, penanda
  latar; 0 di `/login`, `/cek-tagihan`, `/isolir`; 21 pemakaian primer polos dipetakan ke delapan peran aksen yang
  didokumentasikan; pil primer (#0071E3) satu per halaman.
- **Motif identitas (Jalur serat)**: PASS. `FiberPath` terpasang di profil pelanggan dan semua tabnya, semua 7 status WO,
  detail tiket, detail WO teknisi, detail alarm (hop gagal merah), dan popup peta; hop terakhir selalu bergaris bawah
  aksen; 0 sampel di daftar, dashboard, pengaturan, peta (sesuai rencana). Celah dari rencana (alur provisioning, grid
  area topologi, strip port ODP) diungkap sebagai D-pathless dan pertanyaan #176, bukan disembunyikan.
- **Design Read dideklarasikan sebelum pembuatan**: PASS. Rencana bagian 1; design-system.md bagian 9.

## 10. Blok 4: Craftsmanship dan Quality Locks (semua jawaban harus "tidak")

- **C-1 (keputusan tanpa alasan selain bawaan AI)**: PASS. Setiap keputusan kit punya alasan di design-system.md bagian 1,
  2, 3, 13 (kolom alasan token, D5 sampai D-pathless, ukuran kontrol, tinggi baris, dialog lembar, toast); radius, bayangan,
  gerak merujuk ke DESIGN.md.
- **C-2 (kontrol tanpa fungsi)**: PASS. Lihat R-26 dan R-35: 0 kontrol mati; 56 temuan penutupan (termasuk satu kontrol
  tanpa efek, SHELL-01) diperbaiki dan diverifikasi.
- **C-3 (bagian pengisi templat)**: PASS. Aplikasi back-office: tanpa hero, grid fitur, bar logo, kolom harga, atau "cara
  kerja"; setiap jenis halaman diturunkan dari datanya (design-system.md bagian 10).
- **C-4 (ketahanan)**: PASS. Keadaan kosong, memuat, galat, terlarang (R-27); lima ukuran layar untuk 9 peran (R-03);
  papan ketik saja (R-32); tema terang saja atas A3 (R-34 N/A); CLS lab di bawah 0,1 saat memuat dan galat (R-40).
- **C-5 (klaim fiktif)**: PASS. Lihat R-17, R-18, R-36, R-38.
- **R-05 (komposisi per jenis)**: PASS. Daftar, dashboard, detail (2/3 isi plus 1/3 rel fakta lengket), form satu kolom, kasir dua
  panel, buku kas satu persamaan, laporan, pengaturan dengan indeks lengket, NOC pita plus KPI, peta layar penuh,
  teknisi satu kolom, portal BillCard, isolir satu kartu pesan, kuitansi: komposisi sengaja berbeda (RHYTHM 2), terlihat
  di tangkapan v3 dan di kode (v4).
- **R-11 (radius)**: PASS. `rounded-control` 167, `rounded-chip` 78, `rounded-pill` 19 (hanya aksi), `rounded-sheet` 8, `rounded-full`
  10 (titik dan progres); 0 `rounded-sm/md/lg/xl/2xl/3xl` dan 0 radius arbitrer. Pil adalah aksi, persegi adalah baca.
- **R-15 (CTA generik)**: PASS. 0 "Get Started", "Learn More", "Try Now", "Explore", "Mulai Sekarang", "Selengkapnya", "Klik di
  sini", atau "OK/Ya/Edit/Submit" polos; 40 `confirmLabel` berupa kata kerja plus objek.
- **R-16 (kata pemasaran)**: PASS. 0 "AI-powered", "seamless", "revolutionary", "cutting-edge", "powerful", "canggih", "cerdas"
  dan padanannya di `apps/web/src` dan `index.html`.
- **R-20 (uji tukar logo)**: PASS dengan satu catatan. Halaman staf, portal, isolir, alarm, dan kuitansi tetap khas dengan
  logo lain (Jalur serat, grid port 1:8, PPPoE, kode ODP dan RK, terbilang, "Kondisi jaringan"). Catatan minor:
  `/login` dan `/cek-tagihan` adalah kartu tengah generik.
- **R-21 (mode gelap)**: N/A. Tema terang saja atas keputusan owner A3; token semantik supaya tema gelap bisa ditambah
  nanti. Tidak ada mode gelap yang dipaksakan sebagai bawaan.
- **R-29 (palet)**: PASS. Satu keluarga biru aksi plus netral plus aksen; keluarga status (`lib/status.ts`) dan seri grafik
  (`CHART_SERIES`) adalah sistem terpisah yang terdokumentasi; magenta S3 hanya di grafik RX/TX optik (satu-satunya
  pengecualian rencana); ungu tidak dipakai sebagai status. `palette.test.ts` lulus.
- **R-30 (tidak menjiplak produk lain)**: PASS dengan override tercatat. Tampilan ala Apple diminta eksplisit (A2). Bahasa mengikuti
  DESIGN.md owner dan model liquidglass, dipadu struktur khas produk (Jalur serat, tata bahasa glyph status, chip mode
  perangkat), jadi tidak menirukan Linear, Vercel, Stripe, atau Notion.
- **R-31 (alasan tertulis)**: PASS dengan catatan minor. Alasan ada untuk setiap keputusan besar di design-system.md. Tiga
  nilai kecil belum beralasan satu baris: `blur(16px) saturate(1.6)` (diambil dari model liquidglass A2), margin
  halaman 16px di bawah 640px, dan kanban bawaan daftar di HP.

## 11. Dokumen (rencana 9.6): **FAIL pada gate-v4, kelima ketidakcocokan disunting 25 Desember 2026 (bagian 1, Penutupan)**

Kata warna dan posisi (`hijau|merah|kuning|biru|ungu|oranye|abu-abu|ikon|pojok|kanan atas|lencana|banner`) di `docs/`,
`ROADMAP.md`, dan `README.md` di-grep (82 kemunculan di luar design-system.md, 30 di dalamnya) dan tiap kemunculan dicek
ke kode. Yang cocok: genieacs.md, mikrotik.md, hotspot-voucher.md, noc.md, alarm-noc.md, qa-tampilan.md (penanda alarm peta:
persegi merah untuk mayor/kritis, segitiga kuning berbingkai ink untuk minor/info, kanan atas penanda), kotak-masuk-wa.md,
portal-pelanggan.md, pwa-teknisi.md, teknisi.md, owner.md, mulai-cepat.md, super-admin.md, deploy.md, uat/06-noc.md.
Judul panduan stabil (`lib/help.test.ts`, `help-view.test.tsx`). Lima ketidakcocokan, semuanya minor, semuanya di
`docs/design-system.md` kecuali satu baris salinan UI:

| Id | Berkas dan baris | Masalah | Perbaikan yang disarankan |
|---|---|---|---|
| V4-19 | design-system.md:317 | "alarm baru berlabel Baru": tidak ada label itu di kode (daftar alarm, halaman NOC, lencana nav) | Hapus kalimat dalam kurung, atau tambahkan tag info "Baru" di `routes/alarms/alarms-page.tsx` untuk alarm yang `openedAt`-nya dalam jendela tertentu |
| V4-20 | design-system.md:76 dan :86, komentar `lib/status.ts:29` | Dokumen bilang chip LIVE satu-satunya chip merah padat dan isian bahaya padat hanya LIVE dan penghitung peringatan, padahal tag tingkat "Kritis" juga merah padat (`alarms/common.tsx:17`, `alarms-page.tsx:282`); `alarm-noc.md:127` sudah benar | Sebut "dan tag tingkat Kritis" di dua tempat dan di komentar `status.ts` |
| V4-21 | design-system.md:366 | Aturan kapitalisasi kalimat hanya punya dua pengecualian, padahal 18 dari 30 label menu dan judul halaman yang sama memakai huruf kapital tiap kata (Work Order, Menunggu Validasi, Voucher Hotspot, ...) | Tambahkan pengecualian ketiga: nama modul tetap yang dirujuk panduan, UAT, dan E2E |
| V4-22 | `components/settings/payment-gateway-card.tsx:269` | Panah teks dipakai sebagai deskripsi rute ("Cloudflare → Nginx Proxy Manager"), padahal dokumen membatasinya pada perubahan nilai | Ganti kalimatnya menjadi "lewat Cloudflare lalu Nginx Proxy Manager", atau tambahkan pengecualian di dokumen |
| V4-23 | design-system.md:334 | "Satu kolom 720px" untuk Form, padahal `max-w-form` 768px dan `max-w-read` 720px keduanya dipakai (pelanggan baru 768, WO baru 720) | Ubah menjadi "Satu kolom 720 sampai 768px" |

Empat kegagalan putaran 1 (V4-03 `img`/`video` tanpa ukuran, V4-10 peran aksen, V4-17 kata alias ikon, V4-18 strip mode
ACS) sudah diperbaiki dan diverifikasi ulang dari kode di `ad1b69a`.

## 12. Temuan minor yang masih terbuka dan yang diperbaiki di gerbang ini

Semua di bawah ini minor dan tidak mengubah putusan, kecuali yang sudah dihitung di bagian 1.

| Id | Sumber | Ringkasan | Status |
|---|---|---|---|
| gate-v1-r3-F01 | v1 | Balapan tes di spec 02 dan 05: setelah "Mulai kerjakan" spec memuat ulang halaman sebelum respons `POST /start` tiba; permintaan terputus dan antrean outbox terkunci 150 detik (`SENDING_STALE_MS`). Terlihat di dua dari tiga putaran lokal pada mesin jenuh (CPU 70 sampai 100%); di CI hijau. Spec dan `pwa/outbox.ts` tidak diubah wave-7; laju di `main` tidak diukur | Terbuka. Saran: tunggu respons `/start` sebelum `phone.goto`; opsional bersihkan `sendingSince` milik masa hidup halaman sebelumnya |
| gate-v1-r3-F02, F03 | v1 | Spec 12 membaca tab sekali tanpa menunggu daftar laporan; batas waktu tes preflight dan penjaga pemindai berkas tipis di disk lambat | Terbuka, tidak muncul di putaran ini |
| V2A-SKIP-03 | v2a | `/kasir` memfokuskan kolom cari pelanggan, jadi Tab pertama tidak jatuh ke tautan lompat (20 dari 1.375 muatan) | Terbuka; alur kasir yang disengaja, catat di design-system.md bila dipertahankan |
| V2A-LOAD-H1 | v2a | Keadaan memuat halaman detail lead/WO/tiket belum punya h1 dan judul tab masih judul daftar | Terbuka; tampilkan `PageHeader` di atas `LoadingState` |
| V2A-BOOT-01 | v2a | Cangkang boot sebelum `/api/me` menjawab tanpa landmark; sudah ada sebelum redesain | Terbuka, opsional |
| M2 | v2b | Dialog yang dibuka dengan mengeklik baris data belum dibuka oleh `--dialogs`; 13 kontrol unik dilewati crawler diklik terpisah | Terbuka (alat QA); sapuan dialog tersendiri menutupnya |
| M3 | v2b | Bayangan tepi gulir `.scroll-fade-x` memberi teks ink-muted sekitar 4,28:1 di 2,5px terluar, hanya saat digulir; dihitung bukan diamati, tidak terjangkau di keadaan yang diuji | Terbuka, opsional |
| M6 | v2b | CLS lab `/network/reconciliation` 0,095 ketika strip mode datang terlambat (sisa ruang 0,005) | Terbuka; sisihkan tinggi strip selama memuat |
| M7 | v2b | Panel "Perkembangan" tiket portal kosong tanpa EmptyState bila daftar kosong (tidak terjadi di data nyata, tiap tiket punya peristiwa dibuat) | Terbuka |
| M8 | v2b | Tautan kuitansi portal tanpa sesi memanggil API dan menerima 401 sebelum dialihkan ke masuk | Terbuka; 401 diharapkan dan tidak berbahaya |
| M9 | v2b | Tombol "Proses" di kartu antrean provisioning rata kanan di tengah kartu | Terbuka, kosmetik |
| FILTERBAR-PLACEHOLDER-CLIPPED-390 | v3 | Placeholder pencarian terpotong 1 sampai 3 huruf di 390 pada 10 dari 13 daftar (di 360 semua muat) | Terbuka, kosmetik |
| KASIR-DESKTOP-PROSES-BELOW-FOLD | v3 | Kasir desktop 1366x768: "Proses" di bawah lipatan | Terbuka; sengaja ditinggalkan |
| CUSTOMER-DETAIL-THREE-PILLS | v3 | Tiga pil di kepala detail pelanggan | Terbuka; "Buat link login portal" adalah nama tombol E2E (Lampiran A) |
| LOGIN-CEK-TAGIHAN-GENERIC | v3 | Kartu tengah generik | Terbuka; menambah elemen khas akan menambah bundel publik |
| FIBERPATH-WRAP-TRAILING-CONNECTOR | v3 | Penghubung menggantung di akhir baris yang membungkus di rel sempit | Terbuka, kosmetik |
| ODP-CANDIDATE-CHIPS-WRAP-360 | v3 | Chip saran ODP membungkus dua baris di 360 di lembar Tambah layanan | Terbuka, kosmetik |
| GLASS-GHOST-TEXT-NOT-MEASURED | v3 | Teks hantu samar di belakang bilah kaca; kontras di atas ubin OSM sungguhan tidak diukur | Terbuka; masuk daftar UAT |
| DIALOG-SHOT-COVERAGE-LOWER | v3 | Tangkapan dialog 655 (sesudah) lawan 1.182 (sebelum) karena tombol dipindah ke menu "Aksi lain" | Dicatat; bukti dialog dari crawler klik aman, E2E, dan sapuan |

Diperbaiki di gerbang ini dan diverifikasi ulang (ringkas): CLS kuitansi A5/58 mm dan portal (0,155 dan 0,121 menjadi 0),
CLS galat ACS (0,103 menjadi 0,069), CLS Pegawai dan `/customers` galat, kolom cari tab Online (125px menjadi 302px di
360), target sentuh tautan pelanggan di detail alarm 44px, lorong kosong daftar alarm, persamaan buku kas di 360, `h1` di
galat detail dan halaman tidak dikenal, landmark `contentinfo` di semua layar, kepala kuitansi A5 tanpa tabrakan
logo, atribusi peta di layar sentuh, bilah "Proses" kasir di HP, fokus yang jatuh ke `body` setelah aksi (tiga puluhan titik), dua konfirmasi destruktif
yang tidak ada (cabut sesi portal, batalkan tunda isolir), `txCount` akun dan kategori kas yang selalu 0 (galat API
lama yang juga ada di `main`), 404 aplikasi teknisi, dan tombol "Coba tampilkan lagi" yang tidak berefek.

## 13. Daftar UAT owner: "belum diverifikasi di perangkat"

Bagian ini tidak berarti gagal; ini yang tidak bisa dibuktikan di lab dan harus dijalankan owner di perangkat sungguhan
sebelum go-live. Angka lab tidak menggantikan ini.

**Dari rencana 9.4 (manual):**
1. Pemindai barcode SN lewat kamera di Android Chrome **dan** iPhone sungguhan.
2. GPS: izin dan pengambilan lokasi di form lead sales dan form WO teknisi.
3. Menggambar dan mengubah jalur kabel di peta dengan jari.
4. Cetak sungguhan: kuitansi A5 di printer laser (logo berwarna) dan struk 58 mm di printer termal (logo grayscale). Lab:
   PDF satu halaman per dokumen (A5 148,2 x 209,9 mm, 58 mm 57,8 x 99,1 mm, A4 209,9 x 297 mm), tanpa isu.
5. Pasang PWA ("Pasang OMVI Teknisi" dan portal "OMVI NET") dan pembaruan "Versi baru tersedia" lalu "Perbarui" di
   perangkat sungguhan. Lab: uji pembaruan 6 dari 6. Ikon aplikasi terpasang tidak ikut berganti saat logo diunggah.
6. Kaca di Android kelas bawah sungguhan: bandingkan Efek kaca Penuh dan Ringan; bawaan Ringan di perangkat lemah dan
   di PWA teknisi. Angka lab hanya dari CPU 4x lebih lambat.

**Ditambahkan oleh gerbang ini:**
7. Kontras teks di atas ubin peta OSM sungguhan di belakang panel kaca peta (ubin di lab diganti gambar datar).
8. Penanda mode dan konfirmasi LIVE dengan perangkat sungguhan. Di lab hanya jawaban API yang disamarkan; tidak ada
   setelan LIVE yang dinyalakan, tidak ada perangkat yang dihubungi.
9. Keypad isian dBm di iPhone (`inputMode="decimal"`, tanda minus lewat tombol ±) dan tombol "Ambil foto" kamera.
10. Halaman isolir di jaringan sungguhan (di lab peer disamarkan).
11. Fokus awal kasir di kolom cari dan tautan lompat (V2A-SKIP-03): konfirmasi bahwa itu alur yang diinginkan.
12. Keputusan #175 (bundel publik) dan #177 sampai #191 di ROADMAP.

**Baris UAT yang menutup entri R-35 (16 kontrol), semuanya belum dijalankan owner:**

| Berkas dan baris | Kontrol dan hasil yang diharapkan | Rujukan |
|---|---|---|
| `routes/teknisi/account.tsx:121` | "Pasang OMVI Teknisi" muncul hanya setelah `beforeinstallprompt` (Chrome Android, belum terpasang) | UAT manual "PWA install" |
| `routes/teknisi/account.tsx:153, :160, :163` | Dialog "Keluar dan hapus data di HP?" bila ada draf atau antrean: Batal menutup, "Hapus data dan keluar" memanggil logout, Esc menutup | Inspeksi kode |
| `routes/teknisi/fields.tsx:170` | Hapus satu foto lewat tombol silang, konfirmasi "Hapus foto n?" | `docs/uat/05-teknisi.md` B8 |
| `routes/teknisi/fields.tsx:186` | "Ambil foto" membuka kamera HP asli | B8 |
| `routes/teknisi/fields.tsx:456` | Hapus baris material | B7 |
| `routes/teknisi/fields.tsx:469`, `:473` | Kurangi (minimal 1) dan Tambah jumlah material | B7 |
| `routes/teknisi/form.tsx:365` | "Pakai data server" mengganti draf yang lebih lama dari data server pada WO yang dikembalikan | D1 |
| `routes/teknisi/form.tsx:375` | Notice "Mulai kerjakan" untuk WO yang belum dimulai memanggil `startWork()` | B3/B4 |
| `routes/teknisi/form.tsx:410` | "Simpan ke server (belum dikirim)" menyimpan lalu isian tetap ada saat dibuka ulang | B9 |
| `routes/teknisi/form.tsx:426` | Langkah sebelumnya (nonaktif di langkah 1, kursor not-allowed, 48px) | B4 |
| `routes/teknisi/form.tsx:550` | Ketuk baris tinjauan memindah ke langkah isiannya | B10 |
| `routes/teknisi/layout.tsx:53` | Tombol "Perbarui" di bilah status: diuji di lab dengan `pwa-update.mjs`, belum di perangkat | Gerbang akhir |
| `routes/teknisi/outbox-list.tsx:53` | Tautan kode WO di daftar antrean ke `/teknisi/wo/:id` (antrean seed kosong) | Inspeksi kode |

Tanggal di peta penutupan (18 dan 19 Desember 2026) adalah tanggal baris dibuat, bukan tanggal UAT dijalankan.

## 14. Yang tidak dijalankan atau tidak diukur

- **Web Vitals lapangan** (LCP, INP, CLS p75): tidak diukur; semua angka CLS, bundel, dan kaca adalah lab. Skor Lighthouse tidak diambil.
- Kontras di atas ubin OSM sungguhan; kaca di perangkat lemah sungguhan; cetak dan pemasangan PWA di perangkat sungguhan
  (bagian 13).
- Perangkat: tidak ada koneksi ke MikroTik, OLT, GenieACS, WAHA, atau gateway pembayaran; tidak ada WhatsApp terkirim;
  tidak ada setelan yang dinyalakan LIVE; tidak ada `--apply`; tidak ada deploy.
- v3: `--axe`, `--focus`, `--inject`, `--click=safe` bukan bagian cakupannya (dijalankan di v2a dan v2b). Tinjauan
  visual v3 berbasis sampel (sekitar 35 tangkapan) ditambah pemindaian DOM.
- Batas lain: laju balapan E2E di `main` tidak diukur; `layout-stability-guard.test.ts` tidak diuji mutasi; hasil axe
  "incomplete" kontras ditinjau lewat komposit latar (v2a, v2b), bukan satu per satu; komposit kontras dihitung untuk
  owner di HP dan desktop saja (komponen yang sama dipakai peran lain).
- Pengujian API, worker, core, dan paket lain di perbaikan putaran 2 hanya lewat CI (tidak ada perubahan di paket itu);
  v1 menjalankannya penuh di `ad1b69a` (3.446 lulus).

## 15. Artefak lokal

Semua di `D:/Projects/OMVI-qa-out/gate` (tidak di repo, berisi tampilan aplikasi dengan data sintetis):
`gate-v1/r3` (tes, E2E, privasi, gitleaks, CI), `verify/v2a`, `verify/v2b`, `verify/v3` (`crawl`, `perbandingan*`,
`print-after`, `pwa`, `prod-after.log`, `extra`), `verify/v4/r2`, `closure/<kelompok>` (bukti tujuh kelompok), `fix`
(laporan penutupan r1 dan r2), `report/inv` (hitung ulang penutupan untuk laporan ini), `dist/after-ad1b69a` dan
`dist/before-9cd35ad` (dua build), `builder-questions.json`.
