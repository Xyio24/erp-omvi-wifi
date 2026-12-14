/**
 * Idempotency-Key untuk permintaan yang bisa diulang klien tanpa sinyal (PWA teknisi).
 *
 * Header opsional: tanpa header, permintaan jalan seperti biasa. Dengan header:
 *  - kunci baru           -> permintaan dijalankan; respons sukses (2xx) disimpan di idempotency_keys;
 *  - kunci sudah selesai  -> respons PERTAMA dikembalikan (header Idempotent-Replay: true), handler tidak dijalankan lagi;
 *  - kunci sedang jalan   -> 409 (klien mencoba lagi sebentar);
 *  - kunci dipakai untuk permintaan lain (method/path/isi beda) -> 409. Isi permintaan disidik-jari (SHA-256):
 *    JSON memakai isi mentah, multipart memakai field dan isi file; jadi kunci yang sama tidak bisa
 *    mengembalikan hasil unggahan/simpanan lain secara diam-diam;
 *  - respons gagal (non-2xx) tidak disimpan: kunci dilepas supaya klien boleh mencoba lagi setelah memperbaiki masalahnya.
 * Kunci dibatasi per pengguna. Pasang SETELAH autentikasi/RBAC supaya replay tidak melewati pemeriksaan akses.
 */
import { createHash } from "node:crypto";
import { and, eq, idempotencyKeys, sql } from "@omvi/db";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import type { AuthedEnv } from "../types";

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;
/** Permintaan "sedang berjalan" yang lebih tua dari ini dianggap macet (proses mati) dan boleh diambil alih. */
export const IDEMPOTENCY_STALE_SECONDS = 120;
/** Kunci selesai disimpan selama ini; PWA tidak menunda pengiriman lebih lama dari itu. */
export const IDEMPOTENCY_RETENTION_DAYS = 30;

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

/** Sidik jari isi permintaan. Hono menyimpan body di cache, jadi handler/validator masih bisa membacanya. */
async function bodyFingerprint(c: Context): Promise<string> {
  if (c.req.method === "GET" || c.req.method === "HEAD") return "";
  const type = c.req.header("content-type") ?? "";
  try {
    if (/^multipart\/form-data/i.test(type)) {
      const parts: string[] = [];
      for (const [name, value] of await c.req.formData()) {
        if (typeof value === "string") parts.push(`${name}=${value}`);
        else parts.push(`${name}=file:${value.name}:${value.size}:${value.type}:${sha256(new Uint8Array(await value.arrayBuffer()))}`);
      }
      return sha256(parts.sort().join("\n"));
    }
    return sha256(await c.req.text());
  } catch {
    // Isi tidak terbaca: handler akan menolaknya; sidik jari khusus supaya tidak cocok dengan isi sah
    return "unreadable";
  }
}

async function claim(userId: string, key: string, scope: string): Promise<boolean> {
  const rows = await db.insert(idempotencyKeys).values({ userId, key, scope }).onConflictDoNothing().returning({ id: idempotencyKeys.id });
  return rows.length > 0;
}

export function idempotent() {
  return createMiddleware<AuthedEnv>(async (c, next) => {
    const key = c.req.header("idempotency-key");
    if (key === undefined) return next();
    if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new HTTPException(400, { message: "Idempotency-Key: 8–128 karakter huruf, angka, - _ . :" });
    }
    const userId = c.get("user").id;
    const legacyScope = `${c.req.method} ${c.req.path}`;
    const scope = `${legacyScope}#${await bodyFingerprint(c)}`;

    let owned = await claim(userId, key, scope);
    if (!owned) {
      const [row] = await db
        .select()
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
      if (row) {
        // Kunci yang dibuat sebelum sidik jari ada (hanya "METHOD /path") tetap dikenali selama masih disimpan
        if (row.scope !== scope && row.scope !== legacyScope) throw new HTTPException(409, { message: "Idempotency-Key sudah dipakai untuk permintaan lain" });
        if (row.responseStatus !== null) {
          return c.json(row.responseBody ?? null, row.responseStatus as 200, { "Idempotent-Replay": "true" });
        }
        // Masih berjalan: ambil alih hanya bila macet
        const taken = await db
          .delete(idempotencyKeys)
          .where(and(eq(idempotencyKeys.id, row.id), sql`${idempotencyKeys.responseStatus} is null and ${idempotencyKeys.createdAt} < now() - make_interval(secs => ${IDEMPOTENCY_STALE_SECONDS})`))
          .returning({ id: idempotencyKeys.id });
        if (taken.length) owned = await claim(userId, key, scope);
      }
      if (!owned) throw new HTTPException(409, { message: "Permintaan dengan kunci ini sedang diproses; coba lagi sebentar" });
    }

    // Hono menangkap error handler lalu mengisi c.res (next() tidak melempar); cek status respons.
    await next();
    const res = c.res;
    let stored = false;
    if (res.status >= 200 && res.status < 300) {
      try {
        const body: unknown = await res.clone().json();
        await db
          .update(idempotencyKeys)
          .set({ responseStatus: res.status, responseBody: body ?? null })
          .where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
        stored = true;
      } catch {
        // respons bukan JSON: tidak bisa diputar ulang, lepas saja kuncinya
      }
    }
    if (!stored) {
      await db.delete(idempotencyKeys).where(and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)));
    }
    // Pembersihan kunci lama, sesekali saja
    if (Math.random() < 0.02) {
      await db
        .delete(idempotencyKeys)
        .where(sql`${idempotencyKeys.createdAt} < now() - make_interval(days => ${IDEMPOTENCY_RETENTION_DAYS})`)
        .catch(() => undefined);
    }
  });
}
