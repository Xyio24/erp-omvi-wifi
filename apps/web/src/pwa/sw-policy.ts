/**
 * Kebijakan cache service worker (murni, diuji): permintaan mana yang boleh disimpan untuk offline.
 *
 * Aman-by-default: hanya daftar putih data teknisi yang di-cache (network-first). Tidak pernah di-cache:
 * sesi/login (/api/auth, /api/me), isi lampiran (/api/attachments/:id/file; berisi KTP), data pelanggan lengkap,
 * dan respons apa pun yang bertanda Cache-Control: no-store.
 */

/** Nama cache; naikkan versinya bila bentuk data berubah. */
export const SHELL_CACHE = "omvi-teknisi-shell-v1";
export const API_CACHE = "omvi-teknisi-api-v1";

/** Service worker portal pelanggan (public/portal-sw.js): bukan bagian aplikasi teknisi, jadi tidak di-precache dan tidak di-cache. */
const PORTAL_SW_PATH = "/portal-sw.js";

export type Strategy = "bypass" | "navigate" | "static" | "api";

export interface RequestInfo {
  method: string;
  /** URL lengkap permintaan. */
  url: string;
  /** Origin service worker. */
  origin: string;
  /** request.mode */
  mode?: string;
}

const API_ALLOWED: RegExp[] = [
  /^\/api\/work-orders\/?$/,
  /^\/api\/work-orders\/options$/,
  /^\/api\/work-orders\/[0-9a-f-]{36}$/i,
  /^\/api\/attachments\/limits$/,
];

export function classifyRequest(r: RequestInfo): Strategy {
  if (r.method !== "GET") return "bypass";
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    return "bypass";
  }
  if (u.origin !== r.origin) return "bypass";
  const path = u.pathname;

  if (path.startsWith("/api/")) {
    if (API_ALLOWED.some((re) => re.test(path))) return "api";
    // Daftar lampiran WO (id foto & tautan); bukan isi file dan bukan pemilik lain
    if (path === "/api/attachments" && u.searchParams.get("ownerType") === "work_order") return "api";
    return "bypass";
  }
  if (path === "/sw.js" || path === PORTAL_SW_PATH) return "bypass";
  if (r.mode === "navigate") return "navigate";
  if (path.startsWith("/assets/") || /\.(?:png|svg|ico|webmanifest|woff2?|js|css)$/i.test(path)) return "static";
  return "bypass";
}

/** Respons boleh disimpan? (sukses, bukan no-store/private-sensitive, tanpa cookie baru). */
export function isCacheableResponse(res: { status: number; headers: { get(name: string): string | null } }): boolean {
  if (res.status !== 200) return false;
  const cc = (res.headers.get("cache-control") ?? "").toLowerCase();
  if (cc.includes("no-store")) return false;
  if (res.headers.get("set-cookie")) return false;
  return true;
}

/**
 * Chunk halaman desktop berat (peta MapLibre, keuangan, kasir, ...) tidak perlu di-precache untuk teknisi:
 * dipasang di cache saat pertama dibuka online (strategi "static"). Hemat data seluler saat PWA dipasang.
 */
const PRECACHE_SKIP = /^assets\/(?:nodes|maplibre|map|map-picker|finance|inventory|kasir|messages|noc|impor-data|history|recap|receipt)[-.]/;

/** Daftar aset yang di-precache: shell + hasil build (tanpa sourcemap, kedua service worker, dan chunk desktop berat). */
export function precacheList(files: readonly string[]): string[] {
  const keep = files.filter((f) => !f.endsWith(".map") && f !== "sw.js" && `/${f}` !== PORTAL_SW_PATH && !f.startsWith(".") && !PRECACHE_SKIP.test(f));
  const urls = keep.map((f) => `/${f.replace(/\\/g, "/")}`);
  if (!urls.includes("/index.html")) urls.push("/index.html");
  return [...new Set(urls)].sort();
}
