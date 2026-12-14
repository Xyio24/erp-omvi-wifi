import { DEFAULT_SSID_TEMPLATE, ISOLATION_MODES, listCustomerIdStrategies, normalizeMsisdn, ssidTemplateIssues } from "@omvi/core";
import { eq, settings } from "@omvi/db";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import type { AuthedEnv } from "../types";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "format jam HH:MM");
const dbm = z.number().min(-50).max(10);

/** Nomor WhatsApp admin: kosong atau nomor valid (disimpan dinormalisasi, mis. 6281200000001). */
const adminWhatsapp = z
  .string()
  .trim()
  .max(40)
  .default("")
  .transform((s, ctx) => {
    if (s === "") return "";
    const msisdn = normalizeMsisdn(s);
    if (!msisdn) {
      ctx.addIssue({ code: "custom", message: "Nomor WhatsApp admin tidak valid (contoh: 0812-0000-0001)" });
      return z.NEVER;
    }
    return msisdn;
  });

/** Template SSID hotspot, mis. "OMVI-{{nomor_admin}}" (variabel: nomor_admin, id_pelanggan). */
const ssidTemplate = z
  .string()
  .trim()
  .default(DEFAULT_SSID_TEMPLATE)
  .superRefine((t, ctx) => {
    for (const message of ssidTemplateIssues(t)) ctx.addIssue({ code: "custom", message });
  });

/** Skema setiap kunci pengaturan. Kunci di luar daftar ini ditolak. */
export const SETTING_SCHEMAS = {
  company: z.object({
    name: z.string().trim().min(1),
    bankInfo: z.string().trim(),
    phone: z.string().trim(),
    /** Nomor WhatsApp admin untuk SSID hotspot "OMVI-{{nomor_admin}}" (tidak pernah di-hardcode). */
    adminWhatsapp,
  }),
  customer_id: z.object({
    strategy: z
      .string()
      .refine((k) => listCustomerIdStrategies().some((s) => s.key === k), "strategi ID tidak dikenal"),
  }),
  billing: z.object({ mode: z.literal("rolling"), cycleDays: z.number().int().min(1).max(90) }),
  isolation: z.object({
    /** manual (bawaan) = isolir lewat tombol di ERP; auto = job harian mengisolir yang lewat jatuh tempo. */
    mode: z.enum(ISOLATION_MODES).default("manual"),
    isolateProfile: z.string().trim().min(1),
    /** Toleransi hari setelah jatuh tempo sebelum diisolir otomatis (hanya mode auto). */
    graceDays: z.number().int().min(0).max(30).default(0),
    graceMonths: z.number().int().min(1).max(24),
    runAt: hhmm,
  }),
  reminders: z.object({ offsetsDays: z.array(z.number().int().min(0).max(30)).max(5), sendAt: hhmm }),
  optical_thresholds: z
    .object({ rxWarnDbm: dbm, rxCritDbm: dbm, rxHighDbm: dbm, baselineDropDb: z.number().min(0.5).max(10) })
    .refine((t) => t.rxCritDbm < t.rxWarnDbm && t.rxWarnDbm < t.rxHighDbm, "urutan harus: kritis < peringatan < terlalu kuat"),
  provisioning: z.object({
    dryRun: z.boolean(),
    pppoeVlan: z.number().int().min(1).max(4094),
    hotspotVlan: z.number().int().min(1).max(4094),
    vlanProfile: z.string().trim().min(1),
    tcontProfile: z.string().trim().min(1),
    ssidTemplate,
  }),
  whatsapp: z
    .object({
      autoEnabled: z.boolean(),
      minDelaySec: z.number().int().min(0).max(600),
      maxDelaySec: z.number().int().min(0).max(600),
      dailyLimit: z.number().int().min(1).max(5000),
    })
    .refine((w) => w.minDelaySec <= w.maxDelaySec, "jeda minimum harus ≤ jeda maksimum"),
  /** Cek coverage lead: ODP aktif dengan port kosong dalam radius ini dianggap meng-cover. */
  coverage: z.object({
    maxDistanceM: z.number().int().min(10).max(5000),
    maxResults: z.number().int().min(1).max(20),
  }),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_SCHEMAS)[K]>;

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  if (!row) throw new HTTPException(500, { message: `Pengaturan '${key}' belum di-seed` });
  return SETTING_SCHEMAS[key].parse(row.value) as SettingValue<K>;
}

/** Seperti getSetting, tetapi memakai nilai bawaan bila kunci belum di-seed (mis. pengaturan baru setelah update). */
export async function getSettingOrDefault<K extends SettingKey>(key: K, fallback: SettingValue<K>): Promise<SettingValue<K>> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  return row ? (SETTING_SCHEMAS[key].parse(row.value) as SettingValue<K>) : fallback;
}

const keyParam = z.object({ key: z.enum(Object.keys(SETTING_SCHEMAS) as [SettingKey, ...SettingKey[]]) });

export const settingsRoutes = new Hono<AuthedEnv>()
  .get("/", async (c) => {
    const rows = await db.select().from(settings);
    return c.json(Object.fromEntries(rows.map((r) => [r.key, r.value])));
  })
  .get("/customer-id-strategies", (c) =>
    c.json(listCustomerIdStrategies().map((s) => ({ key: s.key, label: s.label, description: s.description }))),
  )
  .put("/:key", requireRole("owner", "super_admin"), v("param", keyParam), v("json", z.unknown()), async (c) => {
    const { key } = c.req.valid("param");
    const value = SETTING_SCHEMAS[key].parse(c.req.valid("json"));
    const user = c.get("user");
    const saved = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(settings).where(eq(settings.key, key));
      const [row] = await tx
        .insert(settings)
        .values({ key, value, updatedBy: user.id })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: user.id, updatedAt: new Date() } })
        .returning();
      await audit(c, tx, { action: "settings.update", entityType: "settings", entityId: key, before: before?.value, after: value });
      return row!;
    });
    return c.json(saved.value);
  });
