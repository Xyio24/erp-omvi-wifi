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
aksen. Gestur ini dipakai di lima tempat saja:

- cincin fokus (`:focus-visible`, 2px dengan jarak 2px dan cincin putih di dalam);
- garis bawah tab aktif;
- garis bawah hop terakhir jalur serat ("di sini");
- sel port milik layanan ini;
- halo pilihan di peta.

### Status (sistem semantik terpisah)

Setiap status tampil sebagai glyph + label teks + warna, tidak pernah warna saja. Glyph adalah SVG inline
`aria-hidden`, bukan karakter teks, supaya pencocokan teks persis di uji e2e tetap utuh.

| Keluarga | Tanda | Teks di putih | Tag (teks di tint) | Isian padat | Glyph |
|---|---|---|---|---|---|
| success | #1E7B34 (5,33) | #1E7B34 5,33 | #1E7B34 di #F0FDF4: 5,09 | #34C759 dengan teks ink 7,99, hanya pita "Normal" NOC | lingkaran penuh |
| warning | #F59E0B + tepi ink 1,5px (isian saja 2,15) | #B45309 5,02 | #92400E di #FFFBEB: 6,84 | #F59E0B dengan ink 8,26 | segitiga |
| danger | #DC2626 (4,83) | #DC2626 4,83 | #B91C1C di #FEF2F2: 5,91 | #B91C1C dengan putih 6,47, hanya chip LIVE dan penghitung peringatan | persegi |
| neutral | #6B7280; isolir #374151 | #4B5563 7,56 | Ink di #F3F4F6: 16,12 | #374151 dengan putih 10,31 | lingkaran kosong (isolir: gembok) |
| info (bukan status) | | #0066CC | #0066CC di #EBF5FF: 5,05 | | i |

- Biru dan ungu tidak pernah menjadi status. Warna status tidak pernah menjadi warna seri, tautan, atau hiasan.
- Isolir abu tua bergembok, bukan merah, supaya di peta tidak terbaca sebagai gangguan jaringan (Q2).
- Pasangan protan sukses/bahaya lemah (ΔE 14,4), jadi glyph wajib di tag, legenda, dan penanda peta.

**Bahasa mode perangkat** (terpisah dari kesehatan): Simulasi (isian #F3F4F6, tepi putus-putus, ikon labu),
LIVE (merah padat #B91C1C, teks putih 600, nama perangkat, ikon siaran), Mode tidak diketahui (putih, tepi #858D9C,
segitiga). LIVE adalah satu-satunya chip merah padat; tag gangguan berupa tint. Chip mode tidak pernah langsung
di atas kaca.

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
- Transisi 150ms `ease`, hanya warna, latar, tepi, bayangan, opasitas. Di `prefers-reduced-motion`: transisi
  0,01ms, animasi berhenti kecuali spinner, `active:scale` dihapus, denyut skeleton berhenti.
- Kartu di alur isi: tepi 1px `outline`, tanpa bayangan.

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
| D-outline | Tombol outline = isian putih + `shadow-raised`, tanpa tepi | Mengikuti DESIGN |
| D-bp | Breakpoint Tailwind dipertahankan | 800/900 di DESIGN hasil ukur satu halaman |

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
  tautan Beranda `/portal` harus berada di dalam scope. Chrome menyatakan portal bisa dipasang tanpa service
  worker (`Page.getInstallabilityErrors` kosong), jadi portal tidak mendapat service worker.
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
| `icons.ts` | ikon menu | Setiap ikon punya alasan relevansi |
