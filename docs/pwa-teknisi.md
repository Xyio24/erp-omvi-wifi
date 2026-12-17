# PWA teknisi (OMVI Teknisi)

Aplikasi web yang bisa dipasang ke layar utama HP teknisi untuk menggantikan Google Form lapangan. Alamat: `/teknisi`.

## Pemasangan
- Buka `https://<alamat-erp>/teknisi` di Chrome Android, login, lalu menu Akun > "Pasang OMVI Teknisi" (atau menu Chrome > "Tambahkan ke layar utama").
- Perlu HTTPS (Cloudflare / Nginx Proxy Manager sudah menyediakannya). Service worker tidak aktif di `vite dev`, hanya di build produksi.
- Teknisi yang login di HP otomatis diarahkan ke `/teknisi`; tautan "Aplikasi lengkap" membuka ERP biasa.

## Yang bekerja tanpa sinyal
- Daftar tugas dan detail WO yang pernah dibuka (cache data teknisi, network-first), serta app shell.
- Mengisi hasil kerja: draf tersimpan terus-menerus di IndexedDB per WO.
- Foto kamera diperkecil di HP (maks. 1600 px, JPEG 0,8) dan disimpan lokal sampai terunggah.
- Mulai kerja, simpan sementara, kirim hasil, dan unggah foto masuk antrean (menu Antrean), dikirim berurutan per WO saat sinyal kembali,
  dengan percobaan ulang bertahap (5 dtk, 10 dtk, ... maks. 5 menit) dan Background Sync bila didukung browser.

## Keamanan data di HP
- Service worker TIDAK menyimpan: sesi/login (`/api/auth`, `/api/me`), isi lampiran (`/api/attachments/:id/file`, termasuk KTP), data pelanggan, dan respons `Cache-Control: no-store`.
- Keluar akun menghapus draf, antrean, foto lokal, dan cache data; bila masih ada yang belum terkirim, pengguna diminta konfirmasi dulu.

## Idempotensi
`POST /work-orders/:id/start`, `PATCH /work-orders/:id/submission`, `POST /work-orders/:id/submit`, dan `POST /attachments` menerima header
`Idempotency-Key` (8-128 karakter). Kunci yang sama mengembalikan hasil pertama (header `Idempotent-Replay: true`) dan tidak membuat duplikat.
Kunci dibatasi per pengguna dan per permintaan; respons gagal melepas kunci; kunci yang macet lebih dari 2 menit diambil alih. Disimpan di tabel `idempotency_keys`.

## Bentrok
Bila WO dibatalkan/dikembalikan/dialihkan saat kiriman masih mengantre, item antrean menjadi "Bentrok" (server 403/404/409) atau "Ditolak" (400/413/415):
tidak dicoba otomatis lagi, draf tetap utuh, dan teknisi diberi penjelasan serta pilihan Coba lagi atau Buang.

## Pemindai barcode
SN ONT dipindai lewat kamera belakang (tombol **Pindai** di isian SN). Cara bacanya dipilih otomatis (`apps/web/src/pwa/scan.ts`, `scanBackend`):

| Perangkat | Cara membaca |
|---|---|
| Chrome Android (ada `BarcodeDetector`) | Pemindai bawaan browser, tanpa pustaka tambahan |
| iPhone/iPad Safari dan browser tanpa `BarcodeDetector` | Dekoder JS **`@zxing/library`** (`apps/web/src/pwa/scan-decoder.ts`) membaca bingkai video lewat `getUserMedia` + canvas |
| Tanpa kamera, atau halaman bukan HTTPS | Tombol **Pindai** tidak tampil; SN diketik manual |

Dekoder JS membaca **Code 128, QR, dan DataMatrix** (jenis label ONT). Teks hasil baca disaring lagi menjadi SN GPON (4 huruf + 8 karakter heksadesimal). Ketik manual selalu tersedia sebagai cadangan.

- **Murni JavaScript, tanpa WebAssembly, `eval`, atau `new Function`**, jadi berjalan di bawah CSP produksi `script-src 'self'` tanpa mengubah `infra/caddy/Caddyfile` (`Permissions-Policy` sudah `camera=(self)`). Pustaka versi 0.23.0 dikunci tepat (tanpa `^`) dan hanya dimuat sebagai chunk terpisah saat pemindai dibuka (`import()` dinamis), jadi tidak membebani halaman lain.
- **iPhone**: pemindai jalan, tetapi iOS tidak punya Background Sync. Kiriman yang mengantre terkirim saat aplikasi dibuka kembali (lihat panduan Teknisi). Kamera hanya bisa dipakai lewat HTTPS dan setelah teknisi mengizinkan akses kamera di Safari.
- Bingkai didekode paling banyak 960 px di sisi terpanjang, tiap ±250 ms.
- Uji: `apps/web/src/pwa/scan-decoder.test.ts` membuat barcode Code 128, QR, dan DataMatrix fiktif dengan penulis zxing lalu membacanya lewat adaptor.

## Tombol Panduan
Tab **Akun** punya tombol **Panduan** yang membuka panduan Teknisi di menu Bantuan (`/bantuan?p=teknisi`, aplikasi lengkap). Dari sana kembali ke aplikasi teknisi dengan tombol Kembali browser.
