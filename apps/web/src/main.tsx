/**
 * Titik masuk tipis. Halaman publik (/isolir, /cek-tagihan) dipakai pelanggan di jaringan lambat
 * (mis. saat diisolir), jadi dimuat dari paket kecil terpisah tanpa router, query client, dan seluruh
 * aplikasi ERP. Semua path lain memuat aplikasi ERP penuh.
 */
import { envLabel, mountEnvBanner } from "./env-banner";
import { applyHeadPlan, headPlanFor } from "./head-links";
import { reloadOnce } from "./lib/chunk-reload";
import { isPublicPath } from "./public/paths";

const publicPath = isPublicPath(window.location.pathname);

// Manifest dan judul aplikasi sesuai bagian situs (D19a; portal "OMVI NET", Q5), sebelum paket halaman dimuat
applyHeadPlan(document, headPlanFor(window.location.pathname, publicPath));

// Staging QA: label "data fiktif" di pojok layar dan awalan judul tab (build produksi tanpa VITE_ENV_LABEL: tidak ada)
const label = envLabel(import.meta.env.VITE_ENV_LABEL as string | undefined);
if (label) mountEnvBanner(document, label);

// Chunk lama hilang setelah rilis baru (tab yang dibiarkan terbuka): muat ulang sekali. Bila sudah pernah
// dalam 30 detik terakhir, biarkan galatnya sampai ke komponen galat rute ("Muat ulang").
window.addEventListener("vite:preloadError", (event) => {
  if (reloadOnce()) event.preventDefault();
});

if (publicPath) void import("./public/entry");
else void import("./app-main");
