/**
 * Laporan harian NOC: tombol "Kirim laporan sekarang" di Pengaturan. API hanya memasukkan permintaan ke antrean;
 * worker menyusun angka dan membuat pesan grup NOC di outbox (tertahan selama kirim otomatis WhatsApp mati).
 * Jadwal otomatis 16.00 WIB dan pengaturan nyala/mati ada di worker dan routes/settings.ts (kunci noc_report).
 */
import { todayLocal } from "@omvi/core";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { audit } from "../lib/audit";
import { requireRole } from "../middleware/auth";
import { enqueueNocReport } from "../services/noc-report-jobs";
import type { AuthedEnv } from "../types";

const canSend = requireRole("admin", "noc");

export const nocReportRoutes = new Hono<AuthedEnv>().post("/send", canSend, async (c) => {
  const user = c.get("user");
  const requestedAt = new Date().toISOString();
  try {
    await enqueueNocReport({ trigger: "manual", requestedBy: user.id, requestedAt });
  } catch (e) {
    console.error("[laporan-noc] Gagal memasukkan job ke antrean:", e instanceof Error ? e.message : e);
    throw new HTTPException(503, { message: "Antrean job tidak terjangkau (Valkey/worker mati). Coba lagi sebentar lagi." });
  }
  await db.transaction((tx) => audit(c, tx, { action: "noc_report.send_now", entityType: "noc_report", entityId: requestedAt, after: { businessDate: todayLocal() } }));
  return c.json({ queued: true, businessDate: todayLocal() }, 202);
});
