/** Logo perusahaan (keputusan owner #54): metadata di baris settings "company_logo"; berkas di lapisan storage. */
import { COMPANY_LOGO_SETTING_KEY, isCompanyLogoMime } from "@omvi/core";
import { eq, settings } from "@omvi/db";
import { z } from "zod";
import { db } from "../db";
import { isValidStorageKey } from "../lib/storage";

export interface LogoMeta {
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
}

export const logoMetaSchema = z.object({ storageKey: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative() });

export async function loadLogoRow(): Promise<{ meta: LogoMeta; updatedAt: Date } | null> {
  const [row] = await db.select().from(settings).where(eq(settings.key, COMPANY_LOGO_SETTING_KEY));
  if (!row) return null;
  const parsed = logoMetaSchema.safeParse(row.value);
  if (!parsed.success || !isValidStorageKey(parsed.data.storageKey) || !isCompanyLogoMime(parsed.data.mimeType)) return null;
  return { meta: parsed.data, updatedAt: row.updatedAt };
}

/** Alamat gambar logo untuk kuitansi (dengan versi supaya cache browser ikut berganti saat logo diganti), atau null. */
export async function companyLogoUrl(): Promise<string | null> {
  const row = await loadLogoRow();
  return row ? `/api/company/logo?v=${row.updatedAt.getTime()}` : null;
}
