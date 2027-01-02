/**
 * Penanda lingkungan non-produksi (staging QA). Aktif hanya bila build diberi VITE_ENV_LABEL (diisi
 * infra/docker-compose.staging.yml); build produksi tidak menampilkan apa pun.
 *
 * Tanpa React supaya tampil di semua bagian situs (ERP, halaman publik, portal) dari titik masuk yang sama.
 * Bentuknya label kecil di pojok kiri bawah, bukan pita di atas: kerangka aplikasi setinggi layar, jadi elemen
 * tambahan di alur dokumen akan membuat halaman ikut tergulir. Judul tab diberi awalan supaya tab staging dan
 * produksi tidak tertukar.
 */

export const ENV_BANNER_ID = "omvi-env-banner";

/** Label yang tampil, atau null bila bukan build staging. */
export function envLabel(raw: string | undefined): string | null {
  const v = raw?.trim();
  return v ? v.slice(0, 40) : null;
}

export function titleWithLabel(title: string, label: string): string {
  const prefix = `[${label}] `;
  return title.startsWith(prefix) ? title : `${prefix}${title}`;
}

export function mountEnvBanner(doc: Document, label: string): void {
  if (doc.getElementById(ENV_BANNER_ID)) return;
  const style = doc.createElement("style");
  // Warna warning-strong (#92400E) dengan teks putih: kontras sekitar 7:1. Disembunyikan saat mencetak kuitansi.
  style.textContent = `#${ENV_BANNER_ID}{position:fixed;left:8px;bottom:8px;z-index:2147483000;pointer-events:none;background:#92400E;color:#fff;font:600 12px/1.2 system-ui,sans-serif;padding:4px 8px;border-radius:6px;box-shadow:0 1px 2px rgb(0 0 0 / .25)}@media print{#${ENV_BANNER_ID}{display:none}}`;
  doc.head.append(style);
  const el = doc.createElement("div");
  el.id = ENV_BANNER_ID;
  el.setAttribute("role", "note");
  el.textContent = `${label}: data fiktif, router dan OLT simulator`;
  doc.body.append(el);

  const apply = () => {
    const next = titleWithLabel(doc.title, label);
    if (doc.title !== next) doc.title = next;
  };
  apply();
  // Halaman mengganti judul sendiri (lib/page-title.ts, kuitansi): awalan dipasang lagi setiap kali berubah
  new MutationObserver(apply).observe(doc.head, { subtree: true, childList: true, characterData: true });
}
