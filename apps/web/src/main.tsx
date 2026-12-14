/**
 * Titik masuk tipis. Halaman publik (/isolir, /cek-tagihan) dipakai pelanggan di jaringan lambat
 * (mis. saat diisolir), jadi dimuat dari paket kecil terpisah tanpa router, query client, dan seluruh
 * aplikasi ERP. Semua path lain memuat aplikasi ERP penuh.
 */
import { isPublicPath } from "./public/paths";

if (isPublicPath(window.location.pathname)) void import("./public/entry");
else void import("./app-main");
