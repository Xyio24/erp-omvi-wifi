/**
 * Koreksi jatuh tempo layanan (keputusan owner #53): POST /api/subscriptions/:id/due-date.
 * Hanya owner/super admin; alasan wajib; tercatat di audit dengan nilai sebelum/sesudah.
 * Tidak membuat pembayaran atau baris kas, dan TIDAK mengubah status isolir (buka isolir/isolir tetap manual).
 */
import { dueDateCorrectionBlockedReason, DUE_DATE_CORRECTION_MAX_REASON, DUE_DATE_CORRECTION_MIN_REASON, todayLocal } from "@omvi/core";
import { eq, subscriptions } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";
import { subscriptionPublic } from "./customers";

const DueDateInput = z.object({
  nextDueDate: z.iso.date("Tanggal jatuh tempo tidak valid (YYYY-MM-DD)"),
  reason: z
    .string()
    .trim()
    .min(DUE_DATE_CORRECTION_MIN_REASON, `Alasan wajib diisi (minimal ${DUE_DATE_CORRECTION_MIN_REASON} karakter)`)
    .max(DUE_DATE_CORRECTION_MAX_REASON),
});

export const subscriptionDueDateRoutes = new Hono<AuthedEnv>().post(
  "/:id/due-date",
  requireRole(), // owner & super admin saja
  v("param", uuidParam),
  v("json", DueDateInput),
  async (c) => {
    const { id } = c.req.valid("param");
    const { nextDueDate, reason } = c.req.valid("json");
    const today = todayLocal();
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
      const blocked = dueDateCorrectionBlockedReason({
        status: before.status,
        isFasum: before.isFasum,
        current: before.nextDueDate,
        next: nextDueDate,
        today,
      });
      if (blocked) throw new HTTPException(409, { message: blocked });
      const [updated] = await tx.update(subscriptions).set({ nextDueDate }).where(eq(subscriptions.id, id)).returning();
      await audit(c, tx, {
        action: "subscription.due_date_correction",
        entityType: "subscription",
        entityId: id,
        before: { nextDueDate: before.nextDueDate, status: before.status },
        after: { nextDueDate, status: updated!.status, reason },
      });
      return updated!;
    });
    return c.json(subscriptionPublic(row));
  },
);
