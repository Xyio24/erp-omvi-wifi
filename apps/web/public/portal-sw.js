// Service worker portal pelanggan (scope /portal). Sengaja TANPA cache dan tanpa respons offline:
// portal menampilkan tagihan dan data pribadi per pelanggan, jadi tidak satu pun byte-nya boleh tersimpan di perangkat
// oleh worker ini. Fungsinya hanya satu: peramban lama baru menawarkan "Pasang aplikasi" bila ada worker dengan
// handler fetch yang terdaftar untuk start_url (docs/design-system.md bagian 7).
//
// Aturan berkas ini (dijaga apps/web/tools/portal-sw.test.ts):
//  - tidak memakai Cache Storage dan tidak memuat skrip lain;
//  - handler fetch tidak pernah memanggil respondWith, jadi setiap permintaan tetap ditangani jaringan seperti
//    tanpa service worker (termasuk permintaan Keluar dan Keluar dari semua perangkat);
//  - dilayani dari akar situs supaya batas scope maksimumnya "/" dan scope "/portal" sah tanpa header
//    Service-Worker-Allowed; Caddy menyajikannya dengan Cache-Control no-cache (infra/caddy/Caddyfile).

// Tidak ada isi yang perlu dilindungi, jadi versi baru langsung menggantikan yang lama.
self.addEventListener("install", () => {
  self.skipWaiting();
});

// Sengaja kosong: keberadaan handler yang dihitung, bukan isinya.
self.addEventListener("fetch", () => {});
