# liquidglass (vendor)

Mesin kaca refraksi untuk `GlassSurface` (`src/components/ui/glass.tsx`), atas permintaan owner A2:
"dipakai lebih luas seperti di apple. kalau bisa gunakan model dari sini https://liquidglass.dev/#playground".

| | |
|---|---|
| Sumber | https://github.com/gentpan/liquidglass |
| Commit | `d5db099ef00828496aa2733e4f35542c05a0b1f8` (11 Nov 2026, "Merge pull request #5 from TingChieh/fix/surface-page-edge"), versi paket 1.0.0 |
| Lisensi | MIT, lihat `LICENSE` (disalin apa adanya) |
| Berkas | `lib/liquid-glass.js` -> `liquid-glass.js`, `lib/components.js` -> `components.js` (keduanya disalin byte demi byte, tanpa perubahan) |
| SHA-256 `liquid-glass.js` | `92a62e5b80cfa7e03912b13bdc53aff1c0ae367a5f296de1327e0f62f0579210` (24.816 byte, akhir baris LF seperti di repo sumber) |
| SHA-256 `components.js` | `1c0c518153fdc73fe5dbe88834382e4a2b8fbf8b54666cd4783c75b2f83b8fa4` (61.319 byte, LF) |
| Tipe | `liquid-glass.d.ts` ditulis sendiri untuk API yang dipakai (`createGlass`, `engine`, `DEFAULTS`, `renderLensMap`, `reducedMotion`, `createSpring`) |

Jangan mengubah `liquid-glass.js` atau `components.js`. Untuk memperbarui: salin ulang dari commit baru, baca
ulang kedua berkas sampai habis, perbarui commit dan hash di tabel ini, lalu ulangi pemeriksaan di bawah.
Berkas vendor dibiarkan apa adanya, termasuk tanda pisah panjang di komentarnya; pemeriksa tanda pisah panjang
harus mengecualikan `src/vendor/**`.

## Yang dipakai

Hanya `createGlass` dari `liquid-glass.js`, lewat impor dinamis di `GlassSurface` (renderer `engine`), dan hanya
bila `engine === "blink"` (Chromium). Safari dan Firefox tetap memakai renderer `css`. `public/entry.tsx` tidak
pernah mengimpor mesin ini.

`components.js` (elemen kustom `lg-*`) **tidak diimpor di mana pun**. Disimpan hanya sebagai acuan nilai optik.
Alasannya (rencana 2.8): `lg-segmented` adalah grup radio padahal spec 03 butuh tombol "Tunai", `lg-switch`
mengubah checkbox menjadi switch, dan perilaku elemen kustom di React 19 belum diverifikasi. Bila suatu saat
ingin diimpor, tinjau dulu temuan di bawah.

## Hasil tinjauan (dibaca penuh, 18 Dec 2026)

`liquid-glass.js`
- Tanpa `fetch`, `XMLHttpRequest`, `eval`, `new Function`, wasm, worker, maupun impor jarak jauh. Tidak ada akses
  jaringan sama sekali.
- Membuat satu `<svg>` tersembunyi di `document.body` (`aria-hidden="true"`, `pointer-events:none`, ukuran 0)
  berisi `<filter>` per permukaan.
- Peta perpindahan digambar di kanvas lalu diubah ke `data:image/png` lewat `toDataURL`, dipakai oleh `feImage`.
  CSP produksi sudah mengizinkan `img-src data:`.
- Mode `backdrop` memasang `style.backdropFilter = url(#id)` hanya bila mesin Blink; selain itu memakai string
  `fallback` (kita isi `blur(16px) saturate(1.6)`, sama dengan kelas `.glass`).
- Memakai `ResizeObserver` untuk menggambar ulang saat ukuran berubah; `destroy()` melepas observer dan filter.
- `createSpring` menghormati `prefers-reduced-motion`.

`components.js` (tidak diimpor)
- Mendefinisikan elemen `lg-*` dan menyisipkan `<style id="liquid-glass-components">`.
- `innerHTML` di baris 760 dan 920 (menyalin isi tombol/tautan), `insertAdjacentHTML` di baris 1025-1027
  (atribut `data-shortcut` dimasukkan ke `<kbd>` tanpa escape: celah XSS bila atribut berasal dari data
  pengguna), dan baris 1159 (SVG ikon toast mentah).
- Memasang listener global `scroll`, `resize`, dan `pointerdown`.
- Komentar kepala menyebut URL CDN liquidglass.dev; jangan pernah memuat apa pun dari sana saat runtime.

## Pemeriksaan spike (18 Dec 2026, diukur, bukan perkiraan)

Harness Playwright terpisah (di luar repo) dengan header CSP produksi dari `infra/caddy/Caddyfile`, Chromium
headless 1440x900, 3 permukaan kaca (sidebar, bilah atas, panel) di atas 240 blok konten, lalu 10 kali gulir dan
2 kali ubah ukuran jendela.

| Kondisi | Hasil |
|---|---|
| Pelanggaran CSP | 0 (event `securitypolicyviolation` dan konsol), tanpa throttle maupun throttle 4x |
| Filter terpasang | `backdrop-filter` terhitung `url("#lg2-v9")` setelah peta selesai digambar (sebelumnya blur CSS) |
| `prefers-reduced-transparency: reduce` | `backdrop-filter: none`, latar `rgb(255, 255, 255)`: aturan `!important` di `.glass` menimpa gaya inline mesin |
| CPU 4x, tanpa mesin (3 kali) | 0 long task |
| CPU 4x, dengan mesin (3 kali) | 2 long task tiap kali; terlama 113, 121, 101 ms; total 170, 197, 173 ms |
| Waktu `createGlass` untuk 3 permukaan, CPU 4x | 8 sampai 20 ms (sinkron); sisanya saat peta digambar |

Kesimpulan: mesin lolos tinjauan, CSP, dan aksesibilitas. Biayanya dua long task sekitar 0,1 detik saat
permukaan dibuat atau diubah ukurannya pada CPU 4x lebih lambat, bukan per bingkai saat menggulir. Karena itu
default "Ringan" (blur CSS) dipakai di perangkat lemah (`deviceMemory <= 4` atau `hardwareConcurrency <= 4`) dan
di PWA teknisi, sesuai rencana 2.8. Pengukuran pada kerangka, peta, dan PWA sungguhan dilakukan ulang di gelombang
berikutnya setelah kerangka baru terpasang.
