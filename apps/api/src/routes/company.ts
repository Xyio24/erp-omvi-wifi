/**
 * Logo perusahaan untuk kuitansi (keputusan owner #54).
 *  - GET /api/company/logo        : gambar logo; semua pegawai yang login (same-origin, cocok dengan CSP produksi).
 *  - GET /api/company/logo/info   : { hasLogo, url, sizeBytes, mimeType, updatedAt } untuk kartu Pengaturan.
 *  - PUT /api/company/logo        : unggah (multipart "file"; PNG/JPEG/WebP maks. 512 KB); owner/super admin.
 *  - DELETE /api/company/logo     : hapus logo; owner/super admin.
 * Metadata disimpan di baris settings "company_logo" (di luar SETTING_SCHEMAS: tidak bisa diisi lewat PUT
 * /api/settings dan tidak dikirim ke browser), berkasnya lewat lapisan storage yang sama dengan lampiran.
 * Jenis file ditentukan dari magic bytes; SVG dan format lain ditolak.
 */
import { COMPANY_LOGO_MAX_BYTES, COMPANY_LOGO_SETTING_KEY, COMPANY_LOGO_TYPES_LABEL, detectFileType, isCompanyLogoMime } from "@omvi/core";
import { eq, settings } from "@omvi/db";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../lib/attachments";
import { audit } from "../lib/audit";
import { v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";
import { companyLogoUrl, loadLogoRow, logoMetaSchema as metaSchema, type LogoMeta } from "../services/company-logo";

const TOO_LARGE = `Ukuran logo melebihi batas ${COMPANY_LOGO_MAX_BYTES / 1024} KB`;
const MULTIPART_OVERHEAD = 64 * 1024;
const IMAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

const UploadForm = z.object({ file: z.instanceof(File, { message: "File logo wajib diunggah" }) });

export const companyRoutes = new Hono<AuthedEnv>()
  .get("/logo/info", async (c) => {
    const row = await loadLogoRow();
    return c.json({
      hasLogo: Boolean(row),
      url: row ? `/api/company/logo?v=${row.updatedAt.getTime()}` : null,
      sizeBytes: row?.meta.sizeBytes ?? null,
      mimeType: row?.meta.mimeType ?? null,
      updatedAt: row?.updatedAt ?? null,
    });
  })

  .get("/logo", async (c) => {
    const row = await loadLogoRow();
    if (!row) throw new HTTPException(404, { message: "Logo perusahaan belum diunggah" });
    const file = await storage.stream(row.meta.storageKey);
    if (!file) throw new HTTPException(404, { message: "File logo tidak ditemukan di penyimpanan" });
    const headers = {
      "Content-Type": row.meta.mimeType,
      "Content-Length": String(file.size),
      "Content-Disposition": 'inline; filename="logo"',
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": IMAGE_CSP,
      // Alamat memuat versi (?v=), jadi aman disimpan lama, hanya di browser pengguna
      "Cache-Control": "private, max-age=86400",
    };
    if (c.req.method === "HEAD") {
      await file.body.cancel();
      return c.body(null, 200, headers);
    }
    return c.body(file.body, 200, headers);
  })

  .put(
    "/logo",
    requireRole(), // owner & super admin saja
    // Batas ukuran SEBELUM isi dibaca
    bodyLimit({ maxSize: COMPANY_LOGO_MAX_BYTES + MULTIPART_OVERHEAD, onError: (c) => c.json({ error: TOO_LARGE }, 413) }),
    v("form", UploadForm),
    async (c) => {
      const { file } = c.req.valid("form");
      if (file.size === 0) throw new HTTPException(400, { message: "File kosong" });
      if (file.size > COMPANY_LOGO_MAX_BYTES) throw new HTTPException(413, { message: TOO_LARGE });
      const data = new Uint8Array(await file.arrayBuffer());
      const type = detectFileType(data);
      if (!type || !isCompanyLogoMime(type.mime)) {
        throw new HTTPException(415, { message: `Jenis file tidak didukung. Gunakan ${COMPANY_LOGO_TYPES_LABEL} (maksimal ${COMPANY_LOGO_MAX_BYTES / 1024} KB).` });
      }
      const user = c.get("user");
      const stored = await storage.put(data, { ext: type.ext, contentType: type.mime });
      let previousKey: string | null = null;
      try {
        const meta: LogoMeta = { storageKey: stored.key, mimeType: type.mime, sizeBytes: stored.size };
        await db.transaction(async (tx) => {
          const [before] = await tx.select().from(settings).where(eq(settings.key, COMPANY_LOGO_SETTING_KEY)).for("update");
          previousKey = metaSchema.safeParse(before?.value).data?.storageKey ?? null;
          await tx
            .insert(settings)
            .values({ key: COMPANY_LOGO_SETTING_KEY, value: meta, updatedBy: user.id })
            .onConflictDoUpdate({ target: settings.key, set: { value: meta, updatedBy: user.id, updatedAt: new Date() } });
          await audit(c, tx, {
            action: "company.logo_update",
            entityType: "settings",
            entityId: COMPANY_LOGO_SETTING_KEY,
            before: before ? { mimeType: (before.value as Partial<LogoMeta>).mimeType, sizeBytes: (before.value as Partial<LogoMeta>).sizeBytes } : null,
            after: { mimeType: meta.mimeType, sizeBytes: meta.sizeBytes },
          });
        });
      } catch (e) {
        await storage.delete(stored.key).catch(() => undefined);
        throw e;
      }
      if (previousKey) await storage.delete(previousKey).catch(() => undefined);
      return c.json({ hasLogo: true, url: await companyLogoUrl(), sizeBytes: stored.size, mimeType: type.mime }, 200);
    },
  )

  .delete("/logo", requireRole(), async (c) => {
    let previousKey: string | null = null;
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(settings).where(eq(settings.key, COMPANY_LOGO_SETTING_KEY)).for("update");
      if (!before) throw new HTTPException(404, { message: "Logo perusahaan belum diunggah" });
      previousKey = metaSchema.safeParse(before.value).data?.storageKey ?? null;
      await tx.delete(settings).where(eq(settings.key, COMPANY_LOGO_SETTING_KEY));
      await audit(c, tx, {
        action: "company.logo_delete",
        entityType: "settings",
        entityId: COMPANY_LOGO_SETTING_KEY,
        before: { mimeType: (before.value as Partial<LogoMeta>).mimeType, sizeBytes: (before.value as Partial<LogoMeta>).sizeBytes },
      });
    });
    if (previousKey) await storage.delete(previousKey).catch(() => undefined);
    return c.json({ hasLogo: false });
  });
