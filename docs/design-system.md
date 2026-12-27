# Sistem desain OMVI ERP (gelombang 7)

Dokumen ini adalah acuan token, aturan pemakaian, dan log keputusan tampilan baru. Sumber gaya adalah DESIGN.md
milik owner (tidak di-commit, dibaca apa adanya). Nilai di sini dijaga oleh uji:

- `apps/web/src/styles.css`: `@theme` (token semantik dan shim nama lama) dan lapisan dasar.
- `apps/web/src/lib/palette.ts`: cermin heksadesimal untuk kanvas (ECharts, MapLibre). `palette.test.ts` memastikan
  nilainya sama dengan `styles.css`.
- `apps/web/src/styles.contrast.test.ts`: menghitung ulang setiap rasio kontras di bawah.
- `apps/web/src/lib/status.ts`: keluarga status, glyph, label domain, dan bahasa mode perangkat.

Tema terang saja (keputusan owner A3). Komponen hanya memakai kelas token, tidak pernah heksadesimal, supaya tema
gelap bisa ditambah nanti tanpa menyentuh halaman.

## 1. Token warna

### Netral dan tingkat teks

| Token | Nilai | Dipakai untuk | Kontras | Alasan |
|---|---|---|---|---|
| `surface` | #FFFFFF | Halaman, kartu, isian, badan dialog | Ink 17,74 | DESIGN: halaman putih |
| `surface-raised` | #F8F9FA | Kepala tabel, bilah filter, panel tonal, isian padat kaca | Ink 16,83, muted 4,59 | DESIGN: permukaan naik bertahap kecil |
| `surface-sunken` | #F3F4F6 | Tombol tonal, tag netral, hover ghost | Ink 16,12, ink-soft 6,87. **ink-muted dilarang** (4,39) | ERP butuh satu isian tonal di bawah putih |
| `surface-pressed` | #D1D5DB | Tonal saat ditekan, penghubung jalur serat | Dekoratif | Langkah tekan yang terlihat (R-39) |
| `outline` | #E5E7EB | Pemisah, tepi kartu, garis baris | 1,24, dekoratif saja | DESIGN |
| `outline-strong` | #858D9C | Tepi input, select, checkbox, sel port kosong | 3,34 / 3,17 / 3,03 di #FFF / #F8F9FA / #F3F4F6 | Batas isian minimal 3:1 (WCAG 1.4.11); owner A1 |
| `ink` | #111827 | Teks, judul, ikon, teks tag netral | 17,74 / 16,83 / 16,12 | DESIGN tingkat teks 1 |
| `ink-muted` | #6B7280 | Teks sekunder, placeholder, label sumbu. **Hanya di #FFFFFF dan #F8F9FA** | 4,83 / 4,59 | DESIGN tingkat teks 2 |
| `ink-soft` | #4B5563 | Tingkat teks 2 **hanya di permukaan tempat muted gagal**: #F3F4F6, tint, kaca | 6,87; 6,85 di #EBF5FF; 4,71 di kaca 80% di atas hitam | Pengganti untuk kontras, bukan tingkat ketiga |
| `mark-neutral` | #374151 | **Bukan teks** (kecuali cetak). Penanda isolir, sel port terpakai, isian netral di bawah putih | Putih di atasnya 10,31 | Tanda gelap yang bukan ink |
| `scrim` | #11182752 | Latar dialog dan laci | Putih di atasnya 2,06: tidak pernah membawa teks | DESIGN |

### Biru aksi dan aksen

| Token | Nilai | Dipakai untuk | Kontras | Alasan |
|---|---|---|---|---|
| `primary` (aksen) | #0A84FF | Cincin fokus, garis tab aktif, ikon menu aktif, hop terakhir jalur serat, sel port milik layanan, halo pilihan peta. **Tidak pernah teks atau isian di bawah teks** | 3,65 di putih, 3,46 di #F8F9FA, 3,31 di #F3F4F6 dan #EBF5FF, 3,18 di daratan OSM | "Key highlight" DESIGN; elemen non-teks cukup 3:1 |
| `primary-strong` | #0071E3 | Tombol terisi saat diam, seri grafik S1 | Putih 4,70 | Owner A1: biru DESIGN sendiri yang lolos dengan teks putih |
| `primary-hover` | #0062C4 | Hover | Putih 5,93 | Langkah lebih gelap dari keadaan diam |
| `primary-active` | #0057AE | Ditekan | Putih 7,06 | Keadaan tekan yang berbeda (R-39) |
| `primary-ink` | #0066CC | Tautan, teks menu aktif, teks info | 5,57 / 5,28 / 5,05 / 5,06 di #FFF / #F8F9FA / #EBF5FF / #F3F4F6 | #0071E3 sebagai teks di #F8F9FA hanya 4,46 |
| `primary-subtle` | #EBF5FF | Baris terpilih, catatan info | Ink 16,08 | Tint, bukan bidang jenuh luas |
| `on-primary` | #FFFFFF | Teks di atas isian biru dan merah | | |
| `selection` | #D6EBFF | Seleksi teks (`::selection`) | Ink tetap terbaca | |

### Gestur aksen (definisi)

**Aksen adalah gestur, bukan hanya warna: garis atau cincin Vivid Blue (#0A84FF) 2px pada satu item yang sedang
aktif.** #0A84FF dan #0071E3 hanya berjarak ΔE76 8,2 (kontras 1,29:1), jadi warna saja hampir tidak terbaca sebagai
aksen. Peran aksen ada delapan dan hanya delapan (jawaban pemilik A1: "penanda terpilih/aktif, progres"):

- cincin fokus (`:focus-visible`, 2px dengan jarak 2px dan cincin putih di dalam);
- garis bawah tab aktif;
- ikon item menu yang sedang aktif (teksnya `primary-ink`);
- garis bawah hop terakhir jalur serat ("di sini");
- sel port milik layanan ini;
- halo pilihan di peta;
- penanda pilihan pada satu kontrol yang sedang terpilih: cincin chip filter yang ditekan, titik radio menu, tepi
  kartu pilihan (pilihan role di Pegawai & Akses, pilihan di formulir work order, layanan atau port ODP yang dipilih);
- isian bilah progres unggah foto.

Di luar delapan peran itu, `primary` tidak dipakai: ikon hiasan dan tepi saat hover atau ditekan memakai `ink`,
`ink-soft`, atau `ink-muted` (mis. tepi hover miniatur foto `border-ink-muted`, tepi tekan kartu tugas
`border-ink-muted`, ikon kunci portal `ink-soft`). Baris tabel yang terpilih memakai tint `primary-subtle`, bukan garis
aksen. Aksi tetap biru lewat `primary-strong` (tombol) dan `primary-ink` (tautan), yang bukan aksen.

### Status (sistem semantik terpisah)

Setiap status tampil sebagai glyph + label teks + warna, tidak pernah warna saja. Glyph adalah SVG inline
`aria-hidden`, bukan karakter teks, supaya pencocokan teks persis di uji e2e tetap utuh.

| Keluarga | Tanda | Teks di putih | Tag (teks di tint) | Isian padat | Glyph |
|---|---|---|---|---|---|
| success | #1E7B34 (5,33) | #1E7B34 5,33 | #1E7B34 di #F0FDF4: 5,09 | #34C759 dengan teks ink 7,99, hanya pita "Normal" NOC | lingkaran penuh |
| warning | #F59E0B + tepi ink 1,5px (isian saja 2,15) | #B45309 5,02 | #92400E di #FFFBEB: 6,84 | #F59E0B dengan ink 8,26 | segitiga |
| danger | #DC2626 (4,83) | #DC2626 4,83 | #B91C1C di #FEF2F2: 5,91 | #B91C1C dengan putih 6,47, hanya chip LIVE, penghitung peringatan, dan tag tingkat Kritis | persegi |
| neutral | #6B7280; isolir #374151 | #4B5563 7,56 | Ink di #F3F4F6: 16,12 | #374151 dengan putih 10,31 | lingkaran kosong (isolir: gembok) |
| info (bukan status) | | #0066CC | #0066CC di #EBF5FF: 5,05 | | i |

- Biru dan ungu tidak pernah menjadi status. Warna status tidak pernah menjadi warna seri, tautan, atau hiasan.
- Isolir abu tua bergembok, bukan merah, supaya di peta tidak terbaca sebagai gangguan jaringan (Q2).
- Pasangan protan sukses/bahaya lemah (ΔE 14,4), jadi glyph wajib di tag, legenda, dan penanda peta.

**Bahasa mode perangkat** (terpisah dari kesehatan): Simulasi (isian #F3F4F6, tepi putus-putus, ikon labu),
LIVE (merah padat #B91C1C, teks putih 600, nama perangkat, ikon siaran), Mode tidak diketahui (putih, tepi #858D9C,
segitiga). LIVE adalah satu-satunya chip mode merah padat; tag gangguan berupa tint, kecuali tingkat Kritis yang
berisi penuh. Chip mode tidak pernah langsung di atas kaca.

### Seri grafik

| Slot | Nilai | vs putih | Gaya garis | Catatan |
|---|---|---|---|---|
| S1 | #0071E3 | 4,70 | Penuh 2px; isian area 8% pada seri kunci | Biru aksi |
| S2 | #0D9488 | 3,74 | Putus-putus 1,5px | Teal brand OMVI lama, sengaja dipertahankan |
| S3 | #A21CAF | 6,32 | Titik 1,5px | **Hanya grafik redaman NOC** (RX ONU, TX ONU, RX OLT) |

- Maksimal 3 seri; identitas tidak pernah warna saja (pola garis + legenda).
- Teks grafik ink; label sumbu 12px #6B7280 di luar area plot; kisi #E5E7EB; garis sumbu #D1D5DB.
- Pita ambang: bahaya `rgba(220,38,38,.08)`, peringatan `rgba(245,158,11,.14)`. Label di pita selalu ink dengan
  halo putih 3px (15,7:1), tidak pernah teks merah di atas pitanya (4,28).
- Aksesibilitas: deskripsi `aria` ECharts, ringkasan tersembunyi visual (terbaru, terendah, tertinggi, jumlah lewat
  ambang), dan tombol "Tabel" yang menampilkan data yang sama.
- API: `seriesStyle`, `barStyle`, `totalLineStyle`, `thresholdBand`, `bandsMarkArea`, `thresholdLine`,
  `summarizeSeries` di `components/chart/theme.ts`; komponen `Chart` menerima `summary` dan `table`.

### Cat peta dan catatan basemap

Cat peta (pelanggan lingkaran, infrastruktur persegi/belah ketupat) memakai `MAP_PAINT` di `lib/palette.ts`.
**Cat hanya divalidasi untuk basemap OSM bawaan (daratan #F2EFE9) dan putih.** Bila `VITE_MAP_STYLE_URL` menunjuk
basemap lain, setiap pasangan kontras penanda (misalnya aksen 3,18, sukses 4,65, bahaya 4,21 di daratan OSM) harus
dihitung ulang terhadap warna daratan basemap itu sebelum dipakai.

## 2. Tipografi, radius, elevasi, gerak

| Token | Nilai | Alasan |
|---|---|---|
| `--font-sans` | system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif | Tanpa unduhan font (jaringan lapangan, PWA luring) |
| `--font-mono` | ui-monospace, "SF Mono", "Cascadia Mono", Consolas, "Roboto Mono", monospace | Hanya pengenal (SN, MAC, IP, PPPoE, kode ODP/RK, ID pelanggan): 0/O dan 1/l harus beda |
| `text-xs` / `text-sm` / `text-base` | 12 / 14 / 16px, tinggi baris 1,5 | Tidak ada teks di bawah 12px di layar |
| `text-xl` / `text-headline` | 20px / 1,25 / -0,01em (headline 600) | h2, judul dialog, h1 ringkas |
| `text-2xl` | 24px / 1,25 | h1 di bawah 640px (judul Indonesia panjang) |
| `text-3xl` / `text-display` | 32px / 1,25 (display 600) | h1 dan satu angka kunci per layar |
| `rounded-chip` | 8px | Tag, lencana, baris menu, tombol ghost dan ikon |
| `rounded-control` | 12px | Isian, kartu, tabel, popover, toast |
| `rounded-sheet` / `rounded-sheet-top` | 18 / 22px | Dialog desktop / sudut atas lembar bawah di HP |
| `rounded-pill` | 24px | Tombol terisi, outline, tonal; jalur segmented. "Pil = bertindak, persegi = membaca" |
| `shadow-raised` | 0 1px 3px rgb(0 0 0 / .08) | Tombol outline, item aktif, segmen terpilih |
| `shadow-floating` | 0 4px 12px rgb(0 0 0 / .10) | Setiap permukaan kaca melayang, popover, menu, toast |
| `max-w-page` / `max-w-form` / `max-w-read` | 1248 / 768 / 720px | DESIGN; form dan bacaan lebih sempit |

- Input 16px di pointer kasar (mencegah zoom iOS saat fokus).
- Transisi 150ms `ease`, hanya warna, latar, tepi, bayangan, opasitas. Di `prefers-reduced-motion` (lapisan dasar di
  `styles.css`): `transition-duration: 0s` (bukan 0,01ms: `transition-property` bawaan `all`, jadi durasi kecil
  tetap membuat transisi sesaat di setiap elemen), animasi 0,01ms dengan satu iterasi, spinner pemuatan tetap
  berputar (1s), denyut skeleton berhenti, `active:scale` dihapus, `scroll-behavior: auto`. Peta memakai
  `jumpTo` sebagai ganti `flyTo` (`components/map/maplibre.ts`, `prefersReducedMotion`).
- Kartu di alur isi: tepi 1px `outline`, tanpa bayangan.
- **Pudar tepi gulir** (`.scroll-fade-x`, tabel dan daftar yang bisa digeser mendatar): bayangan tepi 6px pada
  alfa 0,06, semula 8px pada 0,12. Alfa awal menggelapkan piksel pertama teks yang menyentuh tepi; nilai baru
  memperkecil penggelapan itu dan petunjuk "masih bisa digeser" tetap terlihat. Kontras piksel pertama di tepi
  tidak dihitung otomatis oleh uji (hanya diperiksa lewat crawler), jadi angkanya tidak diklaim di sini.

## 3. Kaca

Kaca hanya di lapisan navigasi dan kontrol (sidebar, bilah atas, laci HP, bilah tab teknisi, bilah portal, bilah
aksi dan filter lengket, bingkai dialog, menu kustom, toast, jalur tab dan segmented, kontrol dan panel peta).
Lapisan isi (kartu, tabel, form, badan dialog, grafik, laporan, kuitansi) tetap padat.

- Hanya lewat `GlassSurface` (`components/ui/glass.tsx`); tidak ada `backdrop-blur` langsung di halaman.
- Renderer: `engine` (refraksi liquidglass, hanya Chromium), `css` (`blur(16px) saturate(1.6)` + tint), `solid`
  (putih padat). Setelan per perangkat "Efek kaca" Penuh / Ringan / Mati (`localStorage omvi.glass`). Bawaan Ringan
  bila `deviceMemory <= 4` atau `hardwareConcurrency <= 4` dan selalu di PWA teknisi; Penuh di tempat lain.
  `prefers-reduced-transparency`, peramban tanpa `backdrop-filter`, dan cetak selalu padat. Halaman publik
  (isolir, cek tagihan) dibatasi ke `css` dan tidak pernah memuat mesin.
- Kaca berteks minimal 80% putih: di atas latar terburuk (hitam) ink 11,05 dan ink-soft 4,71. Teks di kaca hanya
  ink atau ink-soft; tautan, teks status, glyph berwarna, dan chip mode di kaca duduk di chip padat.
- Tidak ada kaca di atas kaca: menu yang dibuka dari bilah kaca dirender padat.
- Permukaan berisi daftar teks panjang (laci menu HP) dibatasi `max="css"`: refraksi mesin membuat judul halaman
  di belakangnya terbaca samar di sela baris menu (QA 390px, Penuh).
- Item terpilih di dalam kaca putih padat (aksen #0A84FF di kaca 80% di atas hitam hanya 2,27).
- Hanya isi asli di belakang kaca; tidak ada gumpalan, gradien, atau kisi tambahan.
- Tinjauan mesin, hash, dan hasil spike: `apps/web/src/vendor/liquidglass/README.md`.

## 4. Logo

Tanda logo saat ini adalah **PROTOTYPE (owner A4, 17 Dec 2026)**: wordmark "OMVI NET" dalam huruf sistem dan
tanda rantai serat (dua hop putih, simpul akhir biru) di atas ubin ink. Geometri di
`components/brand/mark.ts`, komponen `BrandLogo` di `components/brand/brand-logo.tsx`.

- Logo unggahan perusahaan (Pengaturan, fitur unggah logo gelombang 6) menggantikan prototipe di layar lewat
  `GET /api/public/brand`; prototipe menjadi cadangan bila belum ada unggahan atau gambar gagal dimuat.
- Favicon dan ikon PWA adalah render statis tanda prototipe: `node apps/web/tools/brand/render-icons.mjs` lalu
  build ulang. Mengganti logo di Pengaturan **tidak** mengganti ikon aplikasi terpasang; itu butuh render dan
  build ulang.

## 5. Log keputusan

### Jawaban owner (17 Dec 2026), dikutip apa adanya

| # | Jawaban owner | Aturan | Keputusan |
|---|---|---|---|
| A1 | "atur seenak mungkin" (kontras #0A84FF) | R-25 | Isian #0071E3, hover #0062C4, ditekan #0057AE; #0A84FF hanya aksen non-teks; tautan #0066CC; teks sukses #1E7B34, #34C759 hanya isian di belakang ink; muted #6B7280, tidak pernah #9CA3AF; tepi kontrol minimal 3:1 (#858D9C); teks di kaca minimal 4,5:1 di atas latar terburuk |
| A2 | "dipakai lebih luas seperti di apple. kalau bisa gunakan model dari sini https://liquidglass.dev/#playground" | R-10, R-30 | Kaca di lapisan navigasi dan kontrol memakai mesin vendor dengan cadangan CSS; lapisan isi tetap padat |
| A3 | "untuk saat ini, jangan kerjakan mode gelap dulu" | R-21, R-34 | Tema terang saja; hanya token semantik sehingga tema gelap bisa ditambah nanti; R-34 tidak berlaku |
| A4 | "gunakan logo prototype dulu. namun filenya bisa dipilih di bagian pengaturan" | R-23 | Logo prototipe dibuat, bisa diganti lewat unggah logo di Pengaturan, endpoint logo publik yang bisa di-cache |

### Override aturan yang dicatat

- R-10 override: owner memilih kaca luas ala Apple (A2); konten tetap padat.
- R-21: tema terang saja atas keputusan owner (A3).
- R-23: logo prototipe dibuat atas permintaan owner (A4).
- R-30: tampilan ala Apple diminta eksplisit (A2).
- Kontras: owner menyerahkan ke desainer (A1).

### Pertanyaan Q1 sampai Q6: semua DISETUJUI owner (18 Dec 2026) sesuai rekomendasi

| # | Topik | Status |
|---|---|---|
| Q1 | (a) teks 16px di PWA teknisi dan portal; (b) menu samping 14px biasa; (c) judul 20px di halaman kerja padat, 32px di halaman detail, portal, dan publik | Disetujui |
| Q2 | Warna status merah/kuning, biru hanya aksi, ungu bukan status, glyph per status, isolir abu tua bergembok, Fasum tag abu, grafik biru/teal/magenta | Disetujui |
| Q3 | (a) bilah bawah portal di HP; (b) Pengaturan 8 bagian dengan daftar isi | Disetujui |
| Q4 | Penanda merah "LIVE" di bagian atas untuk admin dan NOC | Disetujui |
| Q5 | Portal bisa dipasang sebagai aplikasi "OMVI NET" dengan ikon prototipe | Disetujui |
| Q6 | Kotak "Perlu tindakan" di dashboard dan pita "Kondisi jaringan" di NOC | Disetujui |

### Keputusan tanpa pertanyaan

| # | Keputusan | Alasan |
|---|---|---|
| D5 | Tombol pil dan jalur segmented; tag 8px; isian dan kartu 12px; lembar 18/22 | DESIGN memakai pil hanya untuk tombol; R-11 melarang semua elemen berbentuk pil |
| D6b | Risiko "Sterile Default" disebut | Penyeimbang: motif jalur serat, gestur aksen, lapisan kaca, logo |
| D10 | Monospace sistem hanya untuk pengenal | Tanpa font baru diunduh |
| D16 | Manajemen paket tetap bagian di Pengaturan | Tidak menambah item menu (R-24) |
| D18 | "Bayar online" disembunyikan di listener isolir | Perbaikan Hard Gate R-26: `/portal` di `:8082` dialihkan kembali ke `/isolir`, jadi tombolnya mati di sana. Dikerjakan di API (`onlinePayUrl: null` untuk pemanggil isolir), tanpa perubahan Caddy |
| D19a | Tautan manifest teknisi dan judul Apple "OMVI Teknisi" dicabut saat runtime di `main.tsx` untuk jalur portal dan publik | Perbaikan R-26: tanpa ini pelanggan memasang aplikasi "OMVI Teknisi" yang membuka login staf (lihat bagian 7, kepala dokumen per jalur) |
| D20 | DESIGN.md tetap tidak di-commit | Berkas milik owner; agen membacanya lewat jalur absolut |
| D-outline | Tombol outline = isian putih + `shadow-raised`, tanpa tepi | Mengikuti DESIGN |
| D-bp | Breakpoint Tailwind dipertahankan | 800/900 di DESIGN hasil ukur satu halaman |
| D-ignored | Diabaikan sebagai artefak ukur: `button-secondary` (isian #0A84FF, teks hitam 13,33px), `section` 64px, label "Get started" dan "Explore components" (R-15) | Bukan niat desain |
| D-alarm-path | Detail alarm menampilkan `FiberPath` (hop gagal merah) dari induk alarm dan lingkup alarm itu sendiri | Rencana bagian 4. Hanya hop yang datanya ada (R-17): lingkup tanpa label dan lingkup "system" dilewati. Diuji di `routes/alarms/fiber-hops.test.ts` |
| D-pathless | `FiberPath` terpasang di profil pelanggan, detail work order, detail tiket, detail WO teknisi, dan detail alarm. Belum di alur provisioning dan topologi/area, dan pemilih port ODP memakai ringkasan teks `portStripText`, bukan komponen visual `PortStrip` | Belum dikerjakan di gelombang 7 (peta jalur penuh di layar-layar itu butuh data hop yang belum diverifikasi di sini). Dicatat sebagai pekerjaan lanjutan supaya tidak menjadi lubang yang tersembunyi |

## 6. Migrasi kelas lama

Shim di `@theme` (sementara sampai gelombang 7b selesai): `slate-50..300` menjadi netral baru, `slate-400/500`
menjadi #6B7280, `slate-600` #4B5563, `slate-700..900` ink #111827, `brand-500/600` aksen #0A84FF, `brand-700`
#0066CC, radius `sm` 8 / `md..xl` 12 / `2xl` 18 / `3xl` 22, bayangan kecil menjadi `raised` dan besar menjadi
`floating`. Kode baru hanya memakai token semantik; kelas `slate-*` dan `brand-*` tidak ditambah lagi.

Keadaan akhir 7b (19 Dec 2026): `text-slate-*` 0 dan kelas shim lain (bg, border, divide, ring, dan seterusnya) juga
0 di `apps/web/src`. Shim tetap ada atas keputusan rencana 7.2. `apps/web/tools/legacy-class-ratchet.test.ts`
gagal bila `text-slate-*` muncul lagi atau hitungan per keluarga awalan naik melewati angka yang dibekukan.

Nada `Badge` (7b Finalize): `purple` dan `brand` dihapus, tersisa `slate`, `green`, `red`, `amber`, `blue`. `Badge`
hanya untuk label non-status (Bawaan, Internal, Opsional); status selalu `StatusTag`. Pemetaan yang tidak jelas
dengan sendirinya:

- Voucher "Sedang dipakai" (dulu ungu di `VOUCHER_STATUS_TONE`) menjadi success lewat `VOUCHER_STATUS_META`:
  voucher yang sedang dipakai berarti penjualan berjalan normal, bukan keadaan yang perlu ditindak.
- `RUN_STATUS_TONE` dan `VOUCHER_STATUS_TONE` di `lib/hotspot.ts` sudah tidak dipakai sejak 7b dan dihapus;
  penggantinya `DEVICE_RUN_STATUS` dan `VOUCHER_STATUS_META`.

## 7. Kerangka, judul, dan kepala dokumen

- **Satu navigasi.** `nav-model.ts` memegang urutan menu dan predikat `visible` per peran (diuji per peran). Di
  layar 1024px ke atas menu ada di sidebar kaca; di bawahnya menu pindah ke `<dialog>` modal ("Buka menu"), dan
  kedua versi tidak pernah ada di DOM bersamaan. Pembaca layar selalu menemukan tepat satu landmark "Menu utama".
  Di layar kecil tombol "Buka menu" dan tautan beranda di bilah atas berada di landmark "Navigasi bilah atas", supaya
  halaman tetap punya landmark nav saat laci tertutup.
- **Dokumen tidak ikut bergulir.** Seluruh isi bergulir di `<main>`; dokumen setinggi layar dan tanpa ruang gulir
  sendiri. `<main>` berkelas `relative` supaya teks `sr-only` (absolut tanpa offset) di dalamnya memakai `<main>`
  sebagai acuan, terpotong, dan ikut digulir. Tanpa `relative` acuannya pembungkus kerangka di luar wadah gulir: teks itu
  lolos, dan posisinya yang melewati tinggi layar (judul tersembunyi dashboard, input berkas `peer sr-only` untuk logo
  perusahaan dan kolom "Aksi" di Pengaturan) membuat dokumen bisa digulir. Roda di bilah atas atau sidebar, PageDown, dan End lalu menggeser
  seluruh kerangka ke atas: merek dan bilah atas hilang, area di bawahnya kosong, dan ada dua scrollbar berdampingan.
  Wadah gulir di dalam pembungkus berposisi yang memuat teks `sr-only` harus berposisi juga (contoh: `Board`).
  Kerangka teknisi tidak punya pembungkus berposisi dan, di Chromium 151, teks `sr-only` di dalamnya tidak
  memperluas dokumen (diukur dengan menyisipkan teks 1.500px di bawah lipatan layar HP); Firefox dan Safari belum
  diukur. Dijaga `tools/shell-scroll-guard.test.ts` (sumber) dan E2E 15 (diukur di browser, `docs/e2e.md`).
- **Item aktif** dihitung dengan awalan terpanjang (`activeNavTo`), sehingga `/work-orders/validation` hanya
  menyalakan Menunggu Validasi. Item aktif: baris putih padat, teks `primary-ink`, ikon `primary`.
- **Bilah atas** memuat penanda reboot (kuning, owner/super admin/NOC, menaut ke Status Server), penanda LIVE
  (merah padat, owner/super admin/admin/NOC, dari `GET /api/system/device-modes`), dan tombol akun berisi
  Efek kaca dan Keluar. Kaki sidebar: nama perusahaan dan `Versi <id build>`.
- **Id build** (`__APP_BUILD_ID__`): `OMVI_BUILD_ID` bila diisi, selain itu sha git 10 karakter, "lokal" bila
  tidak ada git (mis. build di dalam Docker tanpa `.git`), "dev" di server pengembangan. Sha dipilih, bukan waktu
  build, supaya build ulang dari kode yang sama tidak mengubah berkas dan memaksa service worker memuat ulang.
- **Judul tab** bertumpuk: shell mendaftarkan judul cadangan dari label menu (prioritas 0), `PageHeader` dan
  halaman mendaftarkan prioritas 1. Format `Judul · OMVI ERP`.
- **Status rute**: memuat (setelah 300 ms), galat (dengan "Muat ulang" dan "Coba tampilkan lagi"), dan 404 tampil
  di dalam kerangka. Chunk lama yang hilang setelah rilis memicu satu kali muat ulang (`vite:preloadError` dan
  galat rute, dijaga sessionStorage 30 detik).
- **Kepala dokumen per jalur** (`head-links.ts`): `/portal` memakai `portal.webmanifest` ("OMVI NET", putih,
  standalone); halaman publik (isolir, cek tagihan) tanpa manifest dan tanpa judul aplikasi Apple; jalur staf
  tetap memakai manifest teknisi. Scope manifest portal `/portal` (bukan `/portal/`) karena `start_url` dan
  tautan Beranda `/portal` harus berada di dalam scope.
- **Service worker portal** (keputusan owner #177). Chromium 151 menyatakan portal bisa dipasang dengan maupun tanpa
  service worker (`Page.getInstallabilityErrors` kosong di kedua keadaan), tetapi peramban lama baru menawarkan
  "Pasang aplikasi" bila ada worker ber-handler `fetch` untuk `start_url`. Maka portal mendapat satu worker yang
  sengaja tidak berbuat apa-apa:
  - **Berkas dan isi.** `apps/web/public/portal-sw.js`, disalin apa adanya ke akar `dist` dan dilayani sebagai
    `/portal-sw.js`. Hanya dua handler: `install` memanggil `skipWaiting`, dan `fetch` kosong yang tidak pernah memanggil
    `respondWith`. Setiap permintaan tetap dijawab jaringan seperti tanpa worker, termasuk `/api/portal/*`, Keluar, dan
    Keluar dari semua perangkat.
  - **Tanpa cache.** Tidak ada Cache Storage, precache, respons offline, atau skrip tambahan. Portal menampilkan tagihan
    dan data pribadi per pelanggan, jadi worker ini tidak boleh menyimpan satu byte pun. Cache Storage berlaku untuk
    seluruh origin: worker portal tidak membuka, mengisi, atau menghapus cache milik worker teknisi.
  - **Mengapa di akar, bukan `/portal/sw.js`.** Scope maksimum sebuah worker adalah direktori skripnya. Dari
    `/portal/sw.js` batasnya `/portal/`, sehingga scope `/portal` ditolak (`SecurityError`) kecuali server mengirim
    `Service-Worker-Allowed: /portal`. Dari `/portal-sw.js` batasnya `/`, jadi
    `register("/portal-sw.js", { scope: "/portal" })` sah tanpa header khusus. Kedua kasus dicoba di Chromium 151.
  - **Caddy** (`infra/caddy/Caddyfile`, di dalam `site_body`): blok `handle /portal-sw.js` sendiri dengan
    `Cache-Control: no-cache` dan `file_server` tanpa `try_files`. Berkas yang hilang menjawab 404, bukan `index.html`
    dengan jenis isi HTML. Listener isolir `:8082` tidak melayaninya. CSP portal tidak perlu `worker-src`:
    `script-src 'self'` sudah berlaku untuk worker. Vite tidak butuh aturan karena pendaftaran hanya terjadi di build
    produksi.
  - **Cakupan.** Scope `/portal` dicocokkan sebagai awalan string: `/portal` dan `/portal/...`, serta `/portalan`
    yang tidak punya isi (worker hanya meneruskannya ke jaringan). Aplikasi staf, teknisi, `/isolir`,
    `/cek-tagihan`, dan `/api` tidak dikontrol. Bila peramban yang sama juga memasang worker teknisi (scope `/`),
    halaman portal dikontrol worker portal (scope terpanjang menang) dan halaman lain tetap worker teknisi.
    `sw-policy.ts` memperlakukan `/portal-sw.js` sebagai `bypass` dan tidak memasukkannya ke precache teknisi.
  - **Pendaftaran.** `registerPortalServiceWorker` (`portal/service-worker.ts`) dipanggil dari `PortalApp`, jadi kodenya
    hanya ikut paket portal (+168 B mentah, +76 B gzip; paket `/isolir` dan `/cek-tagihan` tidak berubah, jadi tidak
    ada tambahan bobot di jalur publik lain, R-40). Hanya build produksi, galat ditelan tanpa teks untuk pengguna. Keluar tidak menyentuh
    worker: tidak ada data yang perlu dihapus, dan pendaftarannya dibiarkan supaya portal tetap bisa dipasang.
  - **Dijaga** oleh `apps/web/tools/portal-sw.test.ts` (isi berkas, blok Caddy, siapa yang mendaftar),
    `apps/web/src/portal/service-worker.test.ts` (scope dan pendaftaran), dan `apps/web/src/pwa/sw-policy.test.ts`.
  - **Belum terbukti.** Manfaat bagi peramban lama tidak bisa diuji di mesin pengembangan karena hanya Chromium 151 yang
    tersedia; yang terbukti adalah pendaftaran, scope, kontrol halaman, Cache Storage kosong, dan alur Keluar.
- **Em dash** tidak dipakai di teks UI maupun komentar; `apps/web/tools/emdash-guard.test.ts` memindai
  `apps/web/src` (kecuali `src/vendor`), `index.html`, `public`, `apps/api/src`, `apps/worker/src`,
  `packages/*/src`, `docs/`, `README.md`, dan `ROADMAP.md`.

## 8. Daftar kit (`apps/web/src/components/ui`)

Satu pintu impor: `components/ui/index.tsx`. Berkas kit tidak mengimpor router, query client, atau `@omvi/core`
penuh (halaman publik ikut memakainya).

| Berkas | Ekspor | Catatan |
|---|---|---|
| `button.tsx` | `Button`, `buttonClass`, `Spinner` | Pil untuk terisi, outline, tonal; persegi 8px untuk ghost dan ikon |
| `form.tsx` | `Field`, `Input`, `Select`, `Textarea`, `Checkbox`, `Radio`, `controlClass` | Label dan petunjuk terhubung lewat `Field` |
| `segmented.tsx` | `SegmentedControl` | Tombol dengan `aria-pressed`, bukan radio |
| `card.tsx` | `Card`, `CardHeader`, `CardTitle`, `CardContent`, `Panel` | Lapisan isi, padat |
| `status-tag.tsx` | `StatusTag`, `StatusText`, `StatusGlyph`, `Badge`, `CountBadge` | Status selalu glyph + teks + warna; `Badge` hanya label non-status |
| `tabs.tsx` | `Tabs`, `TabPanel`, `tabIds` | Roving tabindex, panah, Home/End |
| `dialog.tsx` | `Dialog`, `focusReturnTarget` | Fokus kembali ke pembuka saat ditutup dan saat dilepas; `returnFocus` memberi target cadangan bila pembuka hilang atau dialog dibuka dari URL |
| `confirm-dialog.tsx` | `ConfirmProvider`, `useConfirm` | Pengganti kotak bawaan browser; konfirmasi merusak memfokuskan "Batal" |
| `states.tsx` | `EmptyState`, `FilteredEmptyState`, `LoadingState`, `ErrorState`, `ForbiddenState`, `QueryState`, `QuerySelect` | R-27 |
| `page-header.tsx` | `PageHeader` | Satu h1, judul tab, aksi lain di menu |
| `menu.tsx` | `Menu` | Pola ARIA menu button; memilih item memindah fokus ke pemicu |
| `fiber-path.tsx` | `FiberPath`, `PortStrip`, `fiberPathHtml`, `portStripText` | Motif jalur serat |
| `mode-chip.tsx` | `ModeChip`, `ModeStrip` | Bahasa mode perangkat (Simulasi, LIVE, tidak diketahui) |
| `notice.tsx` | `DeviceNotice`, `CommandBlock`, `SectionLabel`, `TAP_LINK` | Dipindah dari `components/olt/device-notice.tsx` di 7b Finalize; catatan bertanda glyph, blok perintah mono, judul bagian kecil, tautan teks 44px di layar sentuh |
| `bars.tsx` | `FilterBar`, `StickyActionBar` | Bilah kaca lengket |
| `data-display.tsx` | `Stat`, `StatRow`, `KeyFigure`, `FactList`, `Pagination` | Angka dan fakta dari data nyata |
| `table.tsx` | `DataTable`, `Table`, `TableScroll`, `THead`, `Th`, `Tr`, `Td`, `STRETCHED_LINK` | Navigasi baris lewat tautan atau tombol yang direntangkan |
| `glass.tsx` | `GlassSurface` | Satu-satunya jalan ke kaca |
| `toaster.tsx` | `AppToaster` | Tidak diekspor dari `index.tsx` (sonner menyisipkan CSS) |
| `icons.ts` | `NAV_ICONS`, `ICON_RELEVANCE` | Setiap ikon punya alasan relevansi (bagian 12) |

### Aturan impor kit untuk halaman publik

Jalur publik (`public/entry.tsx`, `portal/app.tsx` dan semua yang dijangkau impor statisnya) mengimpor modul kit
langsung (`components/ui/button`, `form`, `states`, `status-tag`, `glass`), **bukan** barel `components/ui`. Barel
menarik modul khusus staf (bars, card, data-display, fiber-path, menu, page-header, segmented, table, tabs) ke
potongan gaya bersama sehingga /isolir, /cek-tagihan, dan /portal ikut mengunduhnya. Aturan ini dijaga
`apps/web/tools/public-bundle-guard.test.ts`, yang menelusuri impor statis dari kedua pintu masuk dan gagal bila
barel, modul khusus staf, react-router, atau react-query terjangkau.

## 9. Design Read dan dial per permukaan

Dial: ENERGY (seberapa keras tampilan menarik perhatian), RHYTHM (seberapa beragam komposisi antar halaman), MOTION
(seberapa banyak gerak). Skala 1 sampai 3.

| Permukaan | Design Read singkat | Dial | Alasan |
|---|---|---|---|
| ERP staf (40 rute di AppShell) | Back-office padat, dipakai seharian di desktop, kadang di HP. Bahasa terang system-ui DESIGN, kaca di lapisan navigasi dan kontrol, lapisan isi padat | E1 / R2 / M1 | Entri data berulang butuh layar tenang tempat hanya status dan aksi berikut yang menonjol. Daftar, detail, form, kasir, buku kas, pengaturan, dan alur bertahap Impor Data sengaja berkomposisi beda. DESIGN menetapkan 0,15 detik |
| Konsol NOC (noc, alarm, peta, topologi, provisioning, jaringan, acs, hotspot) | Konsol pantau dan tulis ke perangkat, dipindai berjam-jam; status jaringan adalah elemen terkeras | E2 / R1 / M1 | Gangguan harus terlihat sekilas; grid tetap supaya mata tahu letak tiap metrik; tanpa denyut dan tanpa grafik beranimasi; alarm yang aktif dikenali dari lencana jumlah di menu dan kolom lama alarm, bukan dari gerak atau label |
| PWA teknisi | Alat lapangan luring, satu tangan, di luar ruangan, HP Android murah. Palet DESIGN diperbesar untuk silau; kaca hanya di bilah tab, bawaan Ringan | E1 / R1 / M1 | Perhatian teknisi ada di tiang, bukan layar; kartu WO dan langkah seragam supaya memori otot bekerja; gerak memakan baterai dan perhatian |
| Portal pelanggan dan halaman publik (isolir, cek tagihan) | Layanan mandiri tagihan dan bantuan untuk pelanggan rumah di HP murah dan koneksi lambat; jumlah tagihan sebagai titik fokus tunggal | E2 / R1 / M1 (isolir E1) | Harus terasa halaman ISP sendiri (logo, nama perusahaan, jumlah jelas) tanpa pemasaran. Isolir E1: pelanggan sudah tertekan, tanpa banjir merah. Publik hanya kaca CSS karena mesin kaca menambah bundel kecil |
| Cetak (kuitansi A5, struk 58 mm, voucher A4, rekap setoran) | Dokumen bukti bayar dan voucher untuk printer laser dan termal | E1 / R1 / M1 (gerak tidak berlaku) | Hanya keluarga huruf DESIGN dan grid 4px yang terbawa. Teks dan garis hitam-abu karena termal mencetak 1-bit dan kuitansi adalah bukti. Tanpa kaca |

Dua tempat pembaca tidak sepakat: ENERGY NOC dipilih 2 (bukan 1) karena status harus keras; MOTION 1 di semua
permukaan karena DESIGN menetapkan 0,15 detik dan tidak ada yang butuh koreografi (pegas mesin kaca tidak dipakai).

## 10. Tata letak per jenis halaman dan titik fokus

Kit sama, komposisi sengaja berbeda (RHYTHM 2). Setiap jenis halaman punya satu titik fokus.

| Jenis | Titik fokus | Komposisi |
|---|---|---|
| Daftar (pelanggan, lead, WO, tiket, staf, inventaris, riwayat kasir, log pesan, pembayaran online) | Tabel hasil | h1 ringkas dengan jumlah dan satu pil utama; FilterBar kaca; DataTable lebar penuh; tanpa strip statistik kecuali memicu aksi. Kanban memakai `components/board/`, lajur #F8F9FA, kartu putih datar; HP bawaan tampilan daftar |
| Dashboard | Panel "Perlu tindakan" (hitungan nyata, baris hanya untuk tujuan yang bisa dibuka perannya, nol disembunyikan) | Angka kunci sebagai baris biasa tanpa kotak ikon, lalu grafik |
| Detail / profil (pelanggan, WO, tiket, lead) | Blok identitas: nama 32px, StatusTag, chip ID mono, FiberPath, satu pil langkah berikut | 2/3 isi utama plus 1/3 rel fakta lengket di #F8F9FA; aksi lain di "Aksi lain"; garis waktu dengan titik netral |
| Form | Pil kirim | Satu kolom 720 sampai 768px (`max-w-read` untuk form pendek seperti work order, `max-w-form` untuk form pelanggan); bagian dipisah ruang kosong dan h2, bukan kartu bertumpuk; label di atas isian; StickyActionBar kaca |
| Kasir | "Total bayar" 32px tabular dengan "Proses Rp X" tepat di bawahnya | Dua panel: fakta pelanggan kiri, pembayaran kanan (lengket). Di HP, StickyActionBar memuat total dan tombol; tombol di dalam kartu disembunyikan di bawah lg supaya hanya ada satu tombol "Proses" per layar |
| Buku kas | Saldo akhir | Satu baris persamaan menggantikan empat kartu statistik; DataTable padat 40px, jumlah bertanda |
| Laporan | Tabel laporan | Bilah periode dan filter kaca lengket; angka kunci sebaris; `tfoot` total; XLSX dan CSV tetap `<a href>` |
| Pengaturan | Bagian yang sedang diubah | Delapan bagian dengan indeks kiri lengket; blok form datar; zona bahaya untuk sakelar LIVE dengan konfirmasi merusak; bilah simpan per bagian |
| Impor Data (alur bertahap, owner dan super admin) | Satu kalimat "Langkah berikutnya" di bawah judul (dibaca ulang tiap keadaan berubah, fokus pindah ke judul hasil setelah simulasi) | Satu kolom `max-w-page`: kalimat vonis, kunci penyimpanan, berkas, lalu daftar langkah bernomor yang dipisah garis (`<details>`, tanpa kartu per langkah) dan Bandingkan di bawahnya. Satu tombol terisi per layar ("Simpan", hanya di hasil simulasi); alasan tombol nonaktif selalu tertulis di bawahnya dan dirujuk `aria-describedby`. Tiga tingkat konfirmasi di Dialog: standar (pengakuan), keuangan dan timpa (angka rupiah, frasa berisi jumlah baris, catatan cadangan, tombol bahaya). Tabel hasil di `TableScroll` selebar isinya, bukan selebar layar |
| Ikhtisar NOC | Pita "Kondisi jaringan" | KPI, satu batang bertumpuk keadaan ONU, daftar kerja; refetch gagal mempertahankan data terakhir dengan chip basi; h1 ringkas |
| Peta | Kanvas | Layar penuh; panel kaca (desktop) atau lembar bawah (HP); satu panel kaca terbuka sekali; h1 tersembunyi visual |
| Alur kerja teknisi | Satu aksi berikutnya | Satu kolom dan satu aksi per layar; kepala putih 56px dengan BrandLogo; aksi bawah lengket; mode fokus form menyembunyikan bilah tab; tombol pil 48px |
| Portal | Jumlah di BillCard (32px tabular, StatusTag di bawahnya) | h1 di setiap halaman; bilah bawah kaca di HP dan bilah atas di desktop (satu elemen DOM yang sama, hanya dipindah CSS); rekening membungkus, bukan `truncate` |
| Publik (isolir, cek tagihan) | Satu kalimat status plus jumlah | Header kaca CSS ringan dengan BrandLogo dan nama perusahaan; satu kartu pesan putih; satu `role="alert"` bertulisan persis |
| Kuitansi | Jumlah dan terbilang | Satu `receipt-document.tsx` presentasional (tanpa router atau query) dipakai kasir dan portal |

## 11. Jarak, kartu, dan Panel

- **Jarak:** basis 4px, langkah 4 / 8 / 16 / 24, jarak bawaan 8. Margin halaman 24px di desktop dan 16px di bawah
  640px. Jarak antarbagian 24px dan 32px di bawah kepala halaman. 64px DESIGN adalah nilai halaman pendaratan dan
  tidak dipakai. Lebar: `max-w-page` 1248, `max-w-form` 768, `max-w-read` 720.
- **Kartu vs Panel:** `Card` adalah wadah lapisan isi tingkat atas (tepi 1px `outline`, putih, tanpa bayangan).
  **Jangan menaruh Card di dalam Card.** Pengelompokan di dalam isi memakai `Panel` (tonal #F8F9FA, tanpa tepi,
  `p-4`): rel fakta, lajur kanban, kelompok bidang.
- **Label bidang** selalu terlihat (`Field`, atau `<label>` / `aria-labelledby` ke teks yang terlihat). Placeholder
  bukan label: `FilterBar` menampilkan label pencarian di atas isian dan baris filter membungkus sebelum kolom
  pencarian menyusut. Pengecualian kecil: kotak centang pemilih baris yang dinamai oleh barisnya (`aria-label`).

## 12. Ikon, huruf, panah, dan gelembung WhatsApp

- **Ikon:** hanya lucide-react, satu ikon per konsep. Setiap ikon yang diimpor harus ada di `NAV_ICONS` (menu) atau
  `ICON_RELEVANCE` (satu kalimat alasan relevansi per ikon) di `components/ui/icons.ts`. Tiga alias lama dari
  rencana 7.4 dilarang: `CheckCircle2`, `AlertTriangle`, `XCircle`; pakai nama kanonik (`CircleCheck`, `TriangleAlert`,
  `CircleX`). Alias lucide lain tidak dijaga uji: lucide-react 1.x mengganti nama banyak ikon dan nama yang kini
  dipakai (mis. `Trash2`, `Home`) mengikuti ekspor paketnya. `apps/web/tools/icon-registry-guard.test.ts` gagal bila ada
  ikon diimpor tanpa entri, entri usang, duplikat dengan `NAV_ICONS`, kalimat tanpa titik, atau satu dari tiga alias itu.
- **Huruf kapital:** teks UI memakai kapitalisasi kalimat. Pengecualian: (1) nomor seri ONT dan awalan model
  (`font-mono uppercase`, ditulis kapital seperti di label perangkat); (2) dokumen cetak: judul "KUITANSI",
  "KUITANSI PEMBAYARAN", cap "DIBATALKAN" dan pita batal tetap kapital karena fungsinya cap dokumen; (3) nama
  modul di menu dan judul halaman yang sama (Work Order, Menunggu Validasi, Voucher Hotspot, Tugas Saya, Status
  Server, Template Pesan, dan sejenisnya) memakai huruf kapital tiap kata karena itu nama tetap yang dirujuk panduan,
  UAT, dan uji E2E.
- **Pengecualian cetak:** kuitansi dan struk memakai hitam dan abu karena termal mencetak 1-bit. Logo A5 menjaga
  warna, logo 58 mm grayscale. Kepala A5 `flex-wrap` dan pembungkus logo `shrink-0` supaya logo tidak menimpa kolom
  nama perusahaan. Logo unggahan memakai kotak tetap (A5 112x64, 58 mm 30mm x 36px, `object-contain`), bukan `w-auto`:
  lebar kepala sama sebelum dan sesudah gambar tiba, jadi blok KUITANSI di kanan tidak berpindah baris dan isi
  kuitansi tidak turun (CLS lab 0,155 di 390px sebelum perbaikan).
- **Panah:** ikon panah (`ArrowLeft`, `ArrowRight`, `ChevronRight`) hanya untuk arah navigasi (Kembali, Lanjut, ke
  halaman lain). Panah teks "→" hanya untuk perubahan nilai "dari ke" (status lama → baru, sebelum → sesudah) dan
  `aria-hidden` bila dekoratif; tidak dipakai sebagai hiasan atau pengganti kata.
- **Gerak peta:** `flyTo` menjadi `jumpTo` di bawah `prefers-reduced-motion` (bagian 2). Atribusi peta di pointer
  kasar diberi `padding-right: 48px` supaya tidak menimpa tombol kontrol 44px.
- **Gelembung WhatsApp** (`components/whatsapp-text.tsx`, pratinjau pesan): bingkai `rounded-control bg-surface-sunken
  p-3`, gelembung dalam `rounded-control rounded-tl-none bg-surface px-3 py-2 text-sm leading-relaxed text-ink` tanpa
  bayangan, penanda cari `rounded-chip bg-warning-tint px-0.5 text-warning-strong`. Hanya token semantik, tanpa
  heksadesimal. Hijau WhatsApp tidak ditiru: pratinjau adalah isi pesan, bukan tiruan aplikasi.

## 13. Alasan ukuran kontrol dan perilaku lapisan (R-31)

Angka di kit bukan selera; tiap satu punya alasan yang bisa diperiksa di kode.

- **Tombol dan target sentuh:** `md` 44px (`h-11`) dan `sm` 36px (`h-9`) yang naik ke 44px di layar sentuh
  (`pointer-coarse:`). 44px adalah batas rencana R-03 untuk jempol; 36px dipertahankan hanya di penunjuk halus karena
  tabel padat dan bilah alat butuh kepadatan di desktop, dan tidak ada jempol di sana. PWA teknisi memakai 48px karena
  dipakai dengan sarung tangan dan satu tangan. Tautan sebaris dalam kalimat dikecualikan (WCAG 2.5.8, pengecualian
  inline); tautan yang berdiri sendiri memakai `TAP_LINK` atau `SMALL_LINK` dengan `min-h-11` dan, untuk kode pendek,
  `min-w-11`.
- **Baris tabel 40 dan 44px:** `compact` 40px untuk tabel padat (log, riwayat), bawaan 44px supaya baris yang bisa
  diketuk di HP tidak lebih kecil dari target sentuh.
- **Sidebar 248px dan bilah atas 56px:** 248px memuat nama menu terpanjang ("Menunggu Validasi" dengan lencana)
  tanpa terpotong di 1024px dan menyisakan kolom isi 1248px di 1440px; 56px (`h-14`) memuat logo 28px, chip LIVE dan
  menu akun, dan sama dengan `scroll-padding-top` (`scroll-pt-16` memberi napas) supaya fokus papan ketik tidak
  berhenti di bawah bilah.
- **Dialog menjadi lembar bawah di bawah 640px:** jempol menjangkau tepi bawah, dan tombol utama ada paling bawah.
  Latar hanya menutup dialog bila `dismissOnBackdrop` (konfirmasi dan dialog baca saja): form panjang tidak boleh
  hilang karena klik meleset. Lembar tanpa pegangan seret karena memang tidak bisa diseret (R-26).
- **Toast:** maksimal 3 tampil, kanan atas di desktop dan tengah bawah di HP (di atas bilah bawah dan area aman),
  memakai kaca renderer css bukan mesin karena toast hidup singkat dan banyak. Kesalahan yang perlu tindakan memakai
  `ErrorState` di halaman, bukan toast yang hilang sendiri.
- **Kotak media tetap (R-40):** gambar dan video membawa `width` dan `height`; logo kuitansi memakai kotak tetap supaya
  lebar kepala tidak berubah saat gambar tiba. Bilah filter selalu terpasang supaya tabel tidak turun saat data tiba.
