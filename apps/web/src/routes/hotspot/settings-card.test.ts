import { DEFAULT_HOTSPOT_SETTINGS } from "@omvi/core";
import { describe, expect, it } from "vitest";
import { hotspotSettingsProblem } from "./settings-card";

describe("blok pengaturan voucher hotspot", () => {
  it("nilai bawaan boleh disimpan", () => {
    expect(hotspotSettingsProblem(DEFAULT_HOTSPOT_SETTINGS)).toBeNull();
  });

  it("alasan Simpan nonaktif menyebut isiannya", () => {
    expect(hotspotSettingsProblem({ ...DEFAULT_HOTSPOT_SETTINGS, loginUrl: "wifi.contoh.test" })).toBe("URL halaman login: URL harus diawali http:// atau https://");
    expect(hotspotSettingsProblem({ ...DEFAULT_HOTSPOT_SETTINGS, resellerCommissionPercent: 90 })).toMatch(/^Komisi reseller: /);
    expect(hotspotSettingsProblem({ ...DEFAULT_HOTSPOT_SETTINGS, usageIntervalMinutes: 2000 })).toMatch(/^Baca pemakaian: /);
  });
});
