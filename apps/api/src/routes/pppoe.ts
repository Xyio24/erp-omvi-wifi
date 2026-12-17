/**
 * Password PPPoE bersama (keputusan pemilik #40a). Hanya owner & super_admin; nilai password HANYA ditulis,
 * tidak pernah dikembalikan (respons hanya memuat penanda hasSharedPassword dan hitungan). Audit tanpa nilai.
 * Mode (shared/unique) diubah lewat PUT /api/settings/pppoe seperti pengaturan lain.
 */
import { pppoeSharedPasswordIssue } from "@omvi/core";
import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { collectPppoeSharedFacts, hasSharedPassword, sharedPasswordUpdatedAt, storeSharedPassword } from "../services/pppoe-shared";
import type { AuthedEnv } from "../types";

const superOnly = requireRole();

const PasswordBody = z.object({
  password: z.string().superRefine((value, ctx) => {
    const issue = pppoeSharedPasswordIssue(value);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  }),
});

export const pppoeSharedRoutes = new Hono<AuthedEnv>()
  /** Status: mode, sudah diisi atau belum, dan berapa layanan yang password tersimpannya berbeda (tanpa nilai apa pun). */
  .get("/", superOnly, async (c) => {
    const facts = await collectPppoeSharedFacts();
    return c.json({ ...facts, updatedAt: await sharedPasswordUpdatedAt() });
  })
  /**
   * Isi/ganti password bersama. Hanya berlaku untuk layanan BARU: layanan yang sudah terpasang tetap membawa
   * password lama (router/ONU belum berubah); hitungan perbedaannya muncul di status & Kesiapan Go-Live.
   */
  .put("/password", superOnly, v("json", PasswordBody), async (c) => {
    const { password } = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const had = await hasSharedPassword(tx);
      await storeSharedPassword(tx, password, user.id);
      await audit(c, tx, {
        action: had ? "pppoe.shared_password_changed" : "pppoe.shared_password_set",
        entityType: "settings",
        entityId: "pppoe",
        before: { hasSharedPassword: had },
        after: { hasSharedPassword: true },
      });
    });
    const facts = await collectPppoeSharedFacts();
    return c.json({ ...facts, updatedAt: await sharedPasswordUpdatedAt() });
  });
