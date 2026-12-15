/**
 * Kesiapan go-live: pemeriksaan konfigurasi hanya-baca (owner, super admin, admin).
 * Tidak ada koneksi ke router, OLT, WAHA, atau layanan luar; tidak mengubah data apa pun.
 * Aturannya ada di packages/core/src/go-live.ts; pengumpulan fakta di services/go-live.ts.
 */
import { evaluateGoLive } from "@omvi/core";
import { Hono } from "hono";
import { requireRole } from "../middleware/auth";
import { collectGoLiveFacts } from "../services/go-live";
import type { AuthedEnv } from "../types";

export const goLiveRoutes = new Hono<AuthedEnv>().get("/", requireRole("admin"), async (c) => {
  const checkedAt = new Date();
  const report = evaluateGoLive(await collectGoLiveFacts(checkedAt));
  return c.json({ ...report, checkedAt: checkedAt.toISOString() });
});
