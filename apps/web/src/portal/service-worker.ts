/**
 * Pendaftaran service worker portal pelanggan. Worker-nya (public/portal-sw.js) tanpa cache dan tanpa respons offline;
 * ia ada supaya peramban lama menganggap portal bisa dipasang. Dipanggil hanya dari PortalApp, jadi /isolir,
 * /cek-tagihan, dan aplikasi staf tidak ikut menanggung kodenya (R-40). Alasan lokasi berkas dan scope: docs/design-system.md bagian 7.
 */

/** Berkas di akar situs: batas scope maksimumnya "/", sehingga scope "/portal" sah tanpa header Service-Worker-Allowed. */
export const PORTAL_SW_URL = "/portal-sw.js";
/** Sama dengan scope di public/portal.webmanifest: "/portal" tanpa garis miring akhir supaya start_url dan tautan Beranda ikut di dalamnya. */
export const PORTAL_SW_SCOPE = "/portal";

/** Hanya build produksi (seperti worker teknisi). Galat pendaftaran tidak perlu ditampilkan: portal berjalan normal tanpa worker. */
export function registerPortalServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register(PORTAL_SW_URL, { scope: PORTAL_SW_SCOPE }).catch(() => undefined);
}
