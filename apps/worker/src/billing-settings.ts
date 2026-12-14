/**
 * Pengaturan yang dibaca job harian penagihan langsung dari tabel settings. Nilai yang tidak ada atau
 * tidak valid jatuh ke bawaan yang AMAN (isolir manual, tanpa toleransi), jadi salah isi pengaturan
 * tidak pernah membuat layanan terisolir otomatis.
 * Skema disamakan dengan apps/api/src/routes/settings.ts (worker tidak mengimpor kode API).
 */
import {
  billingJobsSettingsSchema,
  DEFAULT_BILLING_JOBS_SETTINGS,
  DEFAULT_ISOLATION_MODE,
  DEFAULT_REMINDER_OFFSETS,
  ISOLATION_MODES,
  type BillingJobsSettings,
  type IsolationMode,
} from "@omvi/core";
import type { DbOrTx } from "@omvi/db";
import { settings as settingsTable } from "@omvi/db/schema";
import { z } from "zod";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const IsolationSchema = z.object({
  mode: z.enum(ISOLATION_MODES),
  graceDays: z.number().int().min(0).max(30).default(0),
});
const RemindersSchema = z.object({ offsetsDays: z.array(z.number().int().min(0).max(30)).max(5), sendAt: hhmm });
const CompanySchema = z.object({ name: z.string().min(1), bankInfo: z.string() });
const WhatsappSchema = z.object({ autoEnabled: z.boolean() });

export interface BillingRuntimeSettings {
  billingJobs: BillingJobsSettings;
  isolation: { mode: IsolationMode; graceDays: number };
  reminders: { offsetsDays: number[]; sendAt: string };
  company: { name: string; bankInfo: string };
  whatsapp: { autoEnabled: boolean };
}

export async function readBillingSettings(db: DbOrTx): Promise<BillingRuntimeSettings> {
  const rows = await db.select().from(settingsTable);
  const raw = new Map(rows.map((r) => [r.key, r.value]));
  const parse = <T>(schema: z.ZodType<T>, key: string, fallback: T): T => {
    const r = schema.safeParse(raw.get(key));
    return r.success ? r.data : fallback;
  };
  return {
    billingJobs: parse(billingJobsSettingsSchema, "billing_jobs", DEFAULT_BILLING_JOBS_SETTINGS),
    isolation: parse(IsolationSchema, "isolation", { mode: DEFAULT_ISOLATION_MODE, graceDays: 0 }),
    reminders: parse(RemindersSchema, "reminders", { offsetsDays: [...DEFAULT_REMINDER_OFFSETS], sendAt: "09:00" }),
    company: parse(CompanySchema, "company", { name: "OMVI NET", bankInfo: "" }),
    whatsapp: parse(WhatsappSchema, "whatsapp", { autoEnabled: false }),
  };
}
