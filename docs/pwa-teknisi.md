# PWA teknisi (OMVI Teknisi)

Aplikasi web yang bisa dipasang ke layar utama HP teknisi untuk menggantikan Google Form lapangan. Alamat: `/teknisi`.

## Pemasangan
- Buka `https://<alamat-erp>/teknisi` di Chrome Android, login, lalu menu Akun > "Pasang OMVI Teknisi" (atau menu Chrome > "Tambahkan ke layar utama").
- Perlu HTTPS (Cloudflare / Nginx Proxy Manager sudah menyediakannya). Service worker tidak aktif di `vite dev`, hanya di build produksi.
- Teknisi yang login di HP otomatis diarahkan ke `/teknisi`; tautan "Aplikasi lengkap" membuka ERP biasa.
- Ikon aplikasi (gelombang 7): ubin tinta dengan rantai serat putih dan simpul akhir biru, render statis dari logo prototipe
  (owner A4; `apps/web/tools/brand/render-icons.mjs`, lihat `docs/design-system.md`). Logo unggahan di Pengaturan mengganti logo
  di header aplikasi, tetapi **tidak** mengganti ikon yang terpasang; ikon baru butuh render ulang dan build. HP yang sudah
  memasang ikon lama tetap berfungsi; Chrome Android dapat memperbarui ikon sendiri, iPhone baru setelah aplikasi dipasang ulang
  (pasang ulang hanya bila Antrean kosong, karena di iPhone menghapus aplikasi dari layar utama ikut menghapus datanya).

## Setelah rilis: tekan "Perbarui"
- Service worker baru dipasang di latar belakang tetapi **tidak mengambil alih sendiri** (supaya form yang sedang diisi tidak
  dimuat ulang). Bilah status menampilkan "Versi baru tersedia." dengan tombol **Perbarui**; teknisi menekannya saat tidak sedang
  mengambil foto. Draf dan antrean di IndexedDB tidak tersentuh oleh pembaruan.
- Sampai **Perbarui** ditekan, HP itu tetap memakai tampilan lama. Setelah rilis besar (misalnya redesain gelombang 7), minta
  teknisi membuka aplikasi saat ada sinyal lalu menekan **Perbarui**. Uji otomatisnya: `tools/qa/pwa-update.mjs` (`docs/qa-tampilan.md` bagian 8).

## Tampilan (gelombang 7)
Dial ENERGY 1 / RHYTHM 1 / MOTION 1: perhatian teknisi ada di tiang, bukan di layar. Semua kontrol 48px, teks 16px.
- **Header putih 56px** dengan logo perusahaan (prototipe bila belum diunggah) dan jarak aman notch.
- **Satu bilah status** di slot tetap di bawah header (minimal 48px, tidak pernah mendorong isi): versi baru, tanpa sinyal,
  kiriman bermasalah, kiriman menunggu, memeriksa, atau "Tidak ada kiriman tertunda." Logika urutan: `routes/teknisi/shell-model.ts` (diuji).
- **Bilah tab kaca** (Tugas, Antrean, Akun): kaca hanya di sini (override owner A2), bawaan "Ringan" (blur saja) demi baterai;
  bisa diubah di Akun > **Efek kaca** (Penuh/Ringan/Mati, `localStorage` `omvi.glass`, per perangkat). Tab aktif = tebal + segmen
  putih + garis aksen 2px + `aria-current`; lencana jumlah antrean (CountBadge) setelah label, jadi nama aksesibelnya "Antrean 3".
- **Mode fokus** di `/teknisi/wo/:id/isi`: bilah tab disembunyikan; bilah bawah buram memegang Sebelumnya dan satu aksi berikutnya
  (Lanjut, Periksa, Kirim hasil kerja). `<main>` punya `scroll-padding-bottom` 112px, lebih tinggi dari bilah ini (73px) dan dari
  bilah aksi detail WO, jadi kontrol yang difokus (mis. "Ambil foto", "Galeri") tidak pernah tertutup.
- Isian dBm: teks 16px, tombol ± 48px, akhiran "dBm" di dalam kotak, `inputMode="decimal"` (bukan `numeric`: papan numeric iPhone
  tidak punya tombol desimal). Isian bilangan bulat memakai `numeric`. Isian ya/tidak berupa baris label penuh.
- Foto: petak dengan `width`/`height`, pita status bertint padat dengan glyph (Menunggu sinyal, Terkirim, Gagal unggah, Foto hilang),
  tombol hapus 48px dengan konfirmasi. GPS menampilkan akurasi selama membaik dan bisa dihentikan dengan "Pakai titik sekarang".
- Setiap data punya keadaan memuat, kosong, dan galat dengan **Coba lagi** (48px).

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
- Aksesibilitas layar pemindai: `<dialog>` bawaan lewat `showModal()` (latar inert, fokus terkunci), nama "Pindai barcode SN ONT",
  fokus awal ke **Tutup pemindai** (48px), Esc menutup, fokus kembali ke tombol **Pindai**, jarak aman notch dan bilah gestur.
  Pesan kamera berbahasa Indonesia ("Izin kamera ditolak", "Kamera tidak ditemukan", "Kamera sedang dipakai aplikasi lain").
  Diperiksa dengan kamera palsu Chromium (`--use-fake-device-for-media-stream`); kamera sungguhan di Android dan iPhone tetap UAT.

## Tombol Panduan
Tab **Akun** punya tombol **Panduan** yang membuka panduan Teknisi di menu Bantuan (`/bantuan?p=teknisi`, aplikasi lengkap). Dari sana kembali ke aplikasi teknisi dengan tombol Kembali browser.
