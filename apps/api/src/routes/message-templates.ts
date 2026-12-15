/**
 * Menu "Template Pesan": daftar, ubah, pratinjau, dan kembalikan ke teks bawaan.
 * Variabel yang tidak dikenal ditolak supaya typo seperti {{jatuh_tempoo}} tidak lolos ke pelanggan.
 */
import {
  DEFAULT_MESSAGE_TEMPLATES,
  exampleTemplateValues,
  extractTemplateVariables,
  renderTemplate,
  TEMPLATE_VARIABLES,
  unknownTemplateVariables,
} from "@omvi/core";
import { asc, eq, messageTemplates } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { patchSchema, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";
import { getSetting } from "./settings";

const KNOWN_VARIABLES = Object.keys(TEMPLATE_VARIABLES);
const DEFAULTS = new Map(DEFAULT_MESSAGE_TEMPLATES.map((t) => [t.key, t]));
const canEdit = requireRole("admin");

const keyParam = z.object({ key: z.string().regex(/^[A-Z0-9_]{2,60}$/, "kunci template: huruf besar, angka, _") });

const body = z
  .string()
  .min(1, "isi template wajib diisi")
  .max(4000)
  .superRefine((text, ctx) => {
    const unknown = unknownTemplateVariables(text, KNOWN_VARIABLES);
    if (unknown.length) {
      ctx.addIssue({ code: "custom", message: `Variabel tidak dikenal: ${unknown.map((u) => `{{${u}}}`).join(", ")}` });
    }
  });

const TemplateInput = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullish(),
  audience: z.enum(["customer", "technician_group", "noc_group"]),
  sendMode: z.enum(["auto", "manual", "both"]),
  body,
  active: z.boolean().default(true),
});

/** Nilai contoh + data perusahaan asli dari Pengaturan untuk pratinjau. */
async function previewValues(): Promise<Record<string, string>> {
  const company = await getSetting("company");
  return {
    ...exampleTemplateValues(),
    nama_perusahaan: company.name,
    ...(company.bankInfo ? { info_rekening: company.bankInfo } : {}),
  };
}

function decorate(row: typeof messageTemplates.$inferSelect) {
  const def = DEFAULTS.get(row.key);
  return {
    ...row,
    isBuiltIn: Boolean(def),
    isModified: def ? def.body !== row.body : false,
    usedVariables: extractTemplateVariables(row.body),
    suggestedVariables: def?.variables ?? [],
  };
}

export const messageTemplateRoutes = new Hono<AuthedEnv>()
  .get("/", async (c) => {
    const rows = await db.select().from(messageTemplates).orderBy(asc(messageTemplates.key));
    return c.json(rows.map(decorate));
  })
  .get("/variables", (c) => c.json(Object.values(TEMPLATE_VARIABLES)))
  .post("/preview", v("json", z.object({ body: z.string().max(4000), values: z.record(z.string(), z.string()).optional() })), async (c) => {
    const input = c.req.valid("json");
    const values = { ...(await previewValues()), ...input.values };
    const result = renderTemplate(input.body, values, { onMissing: "keep" });
    return c.json({ ...result, unknown: unknownTemplateVariables(input.body, KNOWN_VARIABLES) });
  })
  .get("/:key", v("param", keyParam), async (c) => {
    const [row] = await db.select().from(messageTemplates).where(eq(messageTemplates.key, c.req.valid("param").key));
    if (!row) throw new HTTPException(404, { message: "Template tidak ditemukan" });
    return c.json(decorate(row));
  })
  /** Buat template baru (mis. pengumuman gangguan massal). */
  .post("/", canEdit, v("json", TemplateInput.extend({ key: keyParam.shape.key })), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(messageTemplates).values({ ...input, updatedBy: user.id }).returning();
      await audit(c, tx, { action: "message_template.create", entityType: "message_template", entityId: input.key, after: created });
      return created!;
    });
    return c.json(decorate(row), 201);
  })
  .put("/:key", canEdit, v("param", keyParam), v("json", patchSchema(TemplateInput)), async (c) => {
    const { key } = c.req.valid("param");
    const input = c.req.valid("json");
    const user = c.get("user");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, key));
      if (!before) throw new HTTPException(404, { message: "Template tidak ditemukan" });
      const [updated] = await tx
        .update(messageTemplates)
        .set({ ...input, updatedBy: user.id })
        .where(eq(messageTemplates.key, key))
        .returning();
      await audit(c, tx, { action: "message_template.update", entityType: "message_template", entityId: key, before, after: updated });
      return updated!;
    });
    return c.json(decorate(row));
  })
  /** Kembalikan isi template bawaan ke teks awal (dari sheet lama). */
  .post("/:key/reset", canEdit, v("param", keyParam), async (c) => {
    const { key } = c.req.valid("param");
    const def = DEFAULTS.get(key);
    if (!def) throw new HTTPException(400, { message: "Template ini bukan bawaan sistem" });
    const user = c.get("user");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(messageTemplates).where(eq(messageTemplates.key, key));
      const [updated] = await tx
        .update(messageTemplates)
        .set({ body: def.body, updatedBy: user.id })
        .where(eq(messageTemplates.key, key))
        .returning();
      if (!updated) throw new HTTPException(404, { message: "Template tidak ditemukan" });
      await audit(c, tx, { action: "message_template.reset", entityType: "message_template", entityId: key, before, after: updated });
      return updated;
    });
    return c.json(decorate(row));
  });
