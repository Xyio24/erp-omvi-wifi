import { isPortalPath } from "@omvi/core/public";

/** Path halaman publik (tanpa login) yang dilayani paket kecil terpisah. */
export const PUBLIC_PATHS = ["/isolir", "/cek-tagihan"] as const;

export function isPublicPath(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, "") || "/";
  return (PUBLIC_PATHS as readonly string[]).includes(clean) || isPortalPath(clean);
}
