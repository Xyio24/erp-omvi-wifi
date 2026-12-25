/**
 * Merek perusahaan untuk halaman publik dan layar login (/api/public/brand dan /api/public/company/logo).
 *
 *  - GET /brand            { companyName, logoUrl | null }: hanya nama perusahaan (sudah tampil di halaman isolir)
 *                          dan alamat logo bila logo diunggah (keputusan owner #54). Tanpa data lain.
 *  - GET /company/logo     gambar logo dengan jenis dari magic bytes, ETag, dan cache publik 5 menit; 404 bila
 *                          belum ada logo.
 *
 * Dipasang SEBELUM publicRoutes di app.ts dan di luar middleware-nya yang memaksa "no-store": merek tidak
 * rahasia dan boleh disimpan cache. Keduanya terjangkau lewat /api/public/* di listener isolir (:8082).
 * Tanpa sesi; dibatasi laju per IP klien.
 */
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { storage } from "../lib/attachments";
import { rateLimit } from "../lib/rate-limit";
import { loadLogoRow } from "../services/company-logo";
import type { AppEnv } from "../types";
import { getSettingOrDefault } from "./settings";

export const BRAND_LIMITS = {
  brand: { limit: 120, windowSec: 60 },
  logo: { limit: 60, windowSec: 60 },
} as const;

export const BRAND_CACHE_CONTROL = "public, max-age=300";
const IMAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

/** ETag kuat dari versi berkas (waktu unggah + ukuran), diberi tanda kutip sesuai RFC 9110. */
const logoEtag = (updatedAt: Date, sizeBytes: number) => `"logo-${updatedAt.getTime()}-${sizeBytes}"`;

/** True bila If-None-Match memuat etag ini (atau "*"); mengabaikan awalan W/. */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const tag = part.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

export const publicBrandRoutes = new Hono<AppEnv>()
  .get("/brand", rateLimit({ name: "public-brand", ...BRAND_LIMITS.brand }), async (c) => {
    const [company, logo] = await Promise.all([
      getSettingOrDefault("company", { name: "OMVI NET", bankInfo: "", phone: "", adminWhatsapp: "" }),
      loadLogoRow(),
    ]);
    c.header("Cache-Control", BRAND_CACHE_CONTROL);
    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.json({
      companyName: company.name,
      logoUrl: logo ? `/api/public/company/logo?v=${logo.updatedAt.getTime()}` : null,
    });
  })

  .get("/company/logo", rateLimit({ name: "public-logo", ...BRAND_LIMITS.logo }), async (c) => {
    const row = await loadLogoRow();
    if (!row) throw new HTTPException(404, { message: "Logo perusahaan belum diunggah" });
    const etag = logoEtag(row.updatedAt, row.meta.sizeBytes);
    const common = {
      ETag: etag,
      "Cache-Control": BRAND_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": IMAGE_CSP,
      "X-Robots-Tag": "noindex, nofollow",
    };
    if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304, common);

    const file = await storage.stream(row.meta.storageKey);
    if (!file) throw new HTTPException(404, { message: "File logo tidak ditemukan di penyimpanan" });
    const headers = {
      ...common,
      "Content-Type": row.meta.mimeType,
      "Content-Length": String(file.size),
      "Content-Disposition": 'inline; filename="logo"',
    };
    if (c.req.method === "HEAD") {
      await file.body.cancel();
      return c.body(null, 200, headers);
    }
    return c.body(file.body, 200, headers);
  });
