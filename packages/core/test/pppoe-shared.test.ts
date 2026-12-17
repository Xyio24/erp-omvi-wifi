import { describe, expect, it } from "vitest";
import {
  DEFAULT_PPPOE_SETTINGS,
  PPPOE_HIDDEN_SETTING_KEYS,
  PPPOE_SHARED_KEY,
  perServicePasswordChangeAllowed,
  pppoeSettingsSchema,
  pppoeSharedPasswordIssue,
  sharedModeRetryAllowed,
} from "../src";

describe("mode password PPPoE bersama (#40a)", () => {
  it("bawaan adalah mode bersama", () => {
    expect(DEFAULT_PPPOE_SETTINGS.mode).toBe("shared");
    expect(pppoeSettingsSchema.parse({}).mode).toBe("shared");
    expect(pppoeSettingsSchema.parse({ mode: "unique" }).mode).toBe("unique");
    expect(pppoeSettingsSchema.safeParse({ mode: "acak" }).success).toBe(false);
  });

  it("baris rahasia tersembunyi dari GET /settings", () => {
    expect(PPPOE_HIDDEN_SETTING_KEYS).toContain(PPPOE_SHARED_KEY);
  });

  it("buat ulang / rotasi per layanan hanya di mode unik", () => {
    expect(perServicePasswordChangeAllowed("shared")).toBe(false);
    expect(perServicePasswordChangeAllowed("unique")).toBe(true);
  });

  it("mode bersama: rotasi yang sudah/mungkin menyentuh ONU boleh diselesaikan, sisanya tidak", () => {
    expect(sharedModeRetryAllowed("onu_done")).toBe(true);
    expect(sharedModeRetryAllowed("onu_unsure")).toBe(true);
    for (const status of ["pending", "failed", "completed", "cancelled", "simulated"]) expect(sharedModeRetryAllowed(status)).toBe(false);
  });

  it("validasi password bersama: panjang, ASCII tanpa spasi, tanpa karakter terlarang CLI ZTE", () => {
    expect(pppoeSharedPasswordIssue("contoh-bersama-123")).toBeNull();
    expect(pppoeSharedPasswordIssue("abc")).toContain("minimal");
    expect(pppoeSharedPasswordIssue("a".repeat(65))).toContain("maksimal");
    expect(pppoeSharedPasswordIssue("ada spasi")).toContain("tanpa spasi");
    expect(pppoeSharedPasswordIssue("kutip'dua")).toContain("tidak boleh");
    expect(pppoeSharedPasswordIssue("pipa|x1")).toContain("tidak boleh");
  });
});
