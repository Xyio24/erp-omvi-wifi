/**
 * Grup tujuan WhatsApp (grup teknisi, grup NOC, ...). Modul lain mengirim ke grup lewat kuncinya
 * (mis. enqueueTemplateMessage({ to: { type: "group", targetKey: "technician_group" } })), jadi
 * chat ID grup bisa diganti tanpa mengubah kode. Grup bawaan tidak bisa dihapus.
 */
import { normalizeMsisdn } from "@omvi/core";
import { asc, eq } from "@omvi/db";
import { waTargets } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";
import { MESSAGE_SENDER_ROLES, targetKeySchema } from "./messages";

/** Grup yang dipakai modul lain (work order, alarm NOC); hanya bisa diubah, tidak dihapus. */
export const BUILT_IN_TARGET_KEYS: readonly string[] = ["technician_group", "noc_group"];
const canManage = requireRole("admin", "noc");

/**
 * Chat ID WAHA: grup "1203...@g.us" (atau format lama "628...-1600000000@g.us"), chat pribadi
 * "628...@c.us", atau nomor biasa (08.../62...) yang diubah menjadi "62...@c.us". "" = kosongkan.
 */
const chatIdSchema = z
  .string()
  .trim()
  .max(80)
  .transform((raw, ctx) => {
    if (raw === "") return null;
    if (/^\d{5,30}(-\d{5,15})?@g\.us$/.test(raw) || /^\d{8,15}@c\.us$/.test(raw)) return raw;
    const msisdn = normalizeMsisdn(raw);
    if (msisdn) return `${msisdn}@c.us`;
    ctx.addIssue({ code: "custom", message: "chat ID tidak valid (contoh grup: 120363000000000000@g.us)" });
    return z.NEVER;
  });

const TargetFields = z.object({
  key: targetKeySchema,
  name: z.string().trim().min(1, "nama wajib diisi").max(80),
  chatId: chatIdSchema.nullish(),
  active: z.boolean(),
});
const TargetInput = TargetFields.extend({ active: z.boolean().default(true) });
/**
 * PATCH tanpa nilai bawaan: field yang tidak dikirim tidak diubah (default `active: true` di sini
 * akan diam-diam mengaktifkan lagi grup yang sudah dinonaktifkan).
 */
const TargetPatch = TargetFields.omit({ key: true })
  .partial()
  .refine((o) => Object.values(o).some((x) => x !== undefined), "tidak ada field yang diubah");

const decorate = (row: typeof waTargets.$inferSelect) => ({ ...row, isBuiltIn: BUILT_IN_TARGET_KEYS.includes(row.key) });

export const waTargetRoutes = new Hono<AuthedEnv>()
  .get("/", requireRole(...MESSAGE_SENDER_ROLES), async (c) => {
    const rows = await db.select().from(waTargets).orderBy(asc(waTargets.name));
    return c.json(rows.map(decorate));
  })
  .post("/", canManage, v("json", TargetInput), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(waTargets)
        .values({ ...input, chatId: input.chatId ?? null })
        .returning();
      await audit(c, tx, { action: "wa_target.create", entityType: "wa_target", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(decorate(row), 201);
  })
  /** Kunci tidak bisa diubah (dipakai kode modul lain). */
  .patch("/:id", canManage, v("param", uuidParam), v("json", TargetPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(waTargets).where(eq(waTargets.id, id));
      if (!before) throw new HTTPException(404, { message: "Grup tujuan tidak ditemukan" });
      const [updated] = await tx.update(waTargets).set(input).where(eq(waTargets.id, id)).returning();
      await audit(c, tx, { action: "wa_target.update", entityType: "wa_target", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(decorate(row));
  })
  .delete("/:id", canManage, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(waTargets).where(eq(waTargets.id, id));
      if (!before) throw new HTTPException(404, { message: "Grup tujuan tidak ditemukan" });
      if (BUILT_IN_TARGET_KEYS.includes(before.key)) {
        throw new HTTPException(400, { message: "Grup bawaan dipakai modul lain dan tidak bisa dihapus; nonaktifkan atau ubah chat ID-nya" });
      }
      await tx.delete(waTargets).where(eq(waTargets.id, id));
      await audit(c, tx, { action: "wa_target.delete", entityType: "wa_target", entityId: id, before });
    });
    return c.json({ ok: true });
  });
