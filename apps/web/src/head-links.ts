/**
 * Tautan <head> untuk pemasangan aplikasi (PWA) per bagian situs, diterapkan main.tsx sebelum paket dimuat.
 *
 * index.html memuat manifest aplikasi teknisi ("OMVI Teknisi", start_url /teknisi) untuk semua path, karena
 * hanya ada satu index.html. Tanpa koreksi ini pelanggan di portal dan halaman publik ditawari memasang aplikasi
 * teknisi yang membuka login staf (D19a), dan di listener isolir :8082 URL manifest bahkan dialihkan ke /isolir.
 *
 * - Halaman publik (/isolir, /cek-tagihan): tanpa manifest dan tanpa judul aplikasi Apple (tidak bisa dipasang).
 * - Portal pelanggan (/portal...): manifest sendiri "OMVI NET" (Q5, disetujui owner 18 Dec 2026).
 * - Selain itu (aplikasi staf dan teknisi): apa adanya dari index.html.
 */
import { isPortalPath } from "@omvi/core/public";

export const PORTAL_MANIFEST = "/portal.webmanifest";
export const PORTAL_APP_TITLE = "OMVI NET";

export interface HeadPlan {
  /** href manifest; null = hapus tautan manifest. undefined = biarkan dari index.html. */
  manifest: string | null | undefined;
  /** Judul aplikasi di layar utama iOS; null = hapus. undefined = biarkan. */
  appleTitle: string | null | undefined;
  /** Meta "...-web-app-capable" dipertahankan? false = hapus (halaman tidak untuk dipasang). */
  installable: boolean;
}

/** Murni (diuji). `isPublic` = path dilayani paket publik kecil (isolir, cek tagihan, portal). */
export function headPlanFor(pathname: string, isPublic: boolean): HeadPlan {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (isPortalPath(clean)) return { manifest: PORTAL_MANIFEST, appleTitle: PORTAL_APP_TITLE, installable: true };
  if (isPublic) return { manifest: null, appleTitle: null, installable: false };
  return { manifest: undefined, appleTitle: undefined, installable: true };
}

/** Terapkan rencana ke dokumen (dipanggil sekali di main.tsx, sebelum paket halaman diimpor). */
export function applyHeadPlan(doc: Document, plan: HeadPlan): void {
  const manifest = doc.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (plan.manifest === null) manifest?.remove();
  else if (plan.manifest !== undefined) {
    if (manifest) manifest.href = plan.manifest;
    else {
      const link = doc.createElement("link");
      link.rel = "manifest";
      link.href = plan.manifest;
      doc.head.appendChild(link);
    }
  }
  const apple = doc.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  if (plan.appleTitle === null) apple?.remove();
  else if (plan.appleTitle !== undefined && apple) apple.content = plan.appleTitle;
  if (!plan.installable) {
    for (const name of ["apple-mobile-web-app-capable", "mobile-web-app-capable"]) doc.querySelector(`meta[name="${name}"]`)?.remove();
  }
}
