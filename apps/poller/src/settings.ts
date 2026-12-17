/** Pengaturan "noc" dari tabel settings (diubah lewat menu Pengaturan di web). */
import { DEFAULT_NOC_SETTINGS, LIVE_CHART_LIMITS, NOC_SETTING_LIMITS, type NocSettings } from "@omvi/core";
import { eq, type Db } from "@omvi/db";
import { settings as settingsTable } from "@omvi/db/schema";
import { getZteSnmpProfile, parseSnmpProfileOverrides, type ZteSnmpProfile, type ZteSnmpProfileOverrides } from "@omvi/zte";
import { z } from "zod";

const int = (key: keyof typeof NOC_SETTING_LIMITS) => z.number().int().min(NOC_SETTING_LIMITS[key][0]).max(NOC_SETTING_LIMITS[key][1]);

/** Sama dengan skema "noc" di apps/api/src/routes/settings.ts. */
export const NocSettingSchema = z.object({
  enabled: z.boolean(),
  onuStateIntervalSec: int("onuStateIntervalSec"),
  opticalIntervalSec: int("opticalIntervalSec"),
  trafficIntervalSec: int("trafficIntervalSec"),
  snmpTimeoutMs: int("snmpTimeoutMs"),
  maxConcurrentDevices: int("maxConcurrentDevices"),
  /** Dipakai API (batas grafik live); poller hanya meneruskannya. */
  liveCharts: z
    .object({
      perUser: z.number().int().min(LIVE_CHART_LIMITS.perUser[0]).max(LIVE_CHART_LIMITS.perUser[1]),
      total: z.number().int().min(LIVE_CHART_LIMITS.total[0]).max(LIVE_CHART_LIMITS.total[1]),
      durationMinutes: z.number().int().min(LIVE_CHART_LIMITS.durationMinutes[0]).max(LIVE_CHART_LIMITS.durationMinutes[1]),
    })
    // Nilai rusak tidak boleh mematikan poller: bawaan dipakai
    .catch({ ...DEFAULT_NOC_SETTINGS.liveCharts }),
});

export interface LoadedNocSettings {
  settings: NocSettings;
  /** Diisi bila pengaturan di database tidak valid (poller lalu dianggap nonaktif). */
  problem?: string;
}

/** Baca pengaturan "noc". Belum ada -> bawaan (nonaktif). Tidak valid -> nonaktif + keterangan. */
export async function loadNocSettings(db: Db): Promise<LoadedNocSettings> {
  const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, "noc"));
  if (!row) return { settings: { ...DEFAULT_NOC_SETTINGS } };
  const parsed = NocSettingSchema.safeParse(row.value);
  if (!parsed.success) {
    return {
      settings: { ...DEFAULT_NOC_SETTINGS, enabled: false },
      problem: "Pengaturan NOC tidak valid (menu Pengaturan); poller dianggap nonaktif",
    };
  }
  return { settings: parsed.data };
}

export interface LoadedSnmpOverrides {
  overrides: ZteSnmpProfileOverrides;
  /** Diisi bila pengaturan "noc_snmp_profile" tidak valid (profil bawaan dipakai). */
  problem?: string;
}

/** Override profil OID SNMP ZTE dari pengaturan "noc_snmp_profile" (hasil verifikasi NOC). */
export async function loadSnmpOverrides(db: Db): Promise<LoadedSnmpOverrides> {
  const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, "noc_snmp_profile"));
  if (!row) return { overrides: {} };
  try {
    return { overrides: parseSnmpProfileOverrides(row.value) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { overrides: {}, problem: `Pengaturan noc_snmp_profile tidak valid, profil bawaan dipakai: ${detail}` };
  }
}

/** Resolver profil per model OLT dengan override pengaturan. */
export function profileResolver(overrides: ZteSnmpProfileOverrides): (model: string) => ZteSnmpProfile {
  return (model) => {
    const key = model.toUpperCase().includes("C300") ? "C300" : "C320";
    return getZteSnmpProfile(model, overrides[key]);
  };
}
