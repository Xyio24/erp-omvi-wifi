/**
 * Perlindungan CSRF untuk API staf (autentikasi lewat cookie sesi).
 *
 * Cookie sesi sudah SameSite=Lax, tetapi itu hanya lapis pertama (tidak berlaku untuk situs "same-site"
 * lain, mis. subdomain yang terkena XSS). Di sini setiap permintaan yang MENGUBAH data wajib lolos:
 *  - Sec-Fetch-Site: cross-site ditolak (header ini tidak bisa dipalsukan skrip di browser);
 *  - header Origin, bila ada, harus salah satu WEB_ORIGIN ("null" dan origin asing ditolak).
 * Klien non-browser (skrip, tes) tidak mengirim kedua header itu dan tidak membawa cookie sesi
 * browser, jadi tetap diizinkan. Route publik (/api/public, /api/webhooks, /api/portal) dipasang
 * SEBELUM middleware ini: tanpa cookie staf, dan portal punya penjaga CSRF sendiri.
 */
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { webOrigins } from "../env";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Murni (mudah diuji): alasan penolakan, atau null bila permintaan boleh lanjut. */
export function csrfViolation(
  method: string,
  headers: { origin?: string | undefined; secFetchSite?: string | undefined },
  allowedOrigins: readonly string[],
): string | null {
  if (SAFE_METHODS.has(method.toUpperCase())) return null;
  const site = headers.secFetchSite?.trim().toLowerCase();
  if (site === "cross-site") return "Permintaan lintas situs ditolak";
  const origin = headers.origin?.trim();
  if (origin !== undefined && !allowedOrigins.includes(origin)) return "Origin permintaan tidak dikenal";
  // same-site (situs lain di domain induk yang sama) tanpa Origin: browser selalu menyertakan Origin pada
  // permintaan yang mengubah data, jadi ketiadaannya pada same-site dianggap tidak wajar
  if (site === "same-site" && origin === undefined) return "Origin permintaan tidak ada";
  return null;
}

export const csrfGuard = createMiddleware(async (c, next) => {
  const reason = csrfViolation(
    c.req.method,
    { origin: c.req.header("origin"), secFetchSite: c.req.header("sec-fetch-site") },
    webOrigins,
  );
  if (reason) throw new HTTPException(403, { message: reason });
  await next();
});
