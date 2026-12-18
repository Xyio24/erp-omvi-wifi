import { describe, expect, it } from "vitest";
import { acsMode, acsModeEntry, acsModeSentence } from "./modes";

describe("mode tugas tulis ACS", () => {
  it("null atau belum termuat = tidak diketahui, bukan simulasi", () => {
    expect(acsMode(null)).toBe("unknown");
    expect(acsMode(undefined)).toBe("unknown");
    expect(acsMode("live")).toBe("live");
    expect(acsMode("dry_run")).toBe("dry_run");
  });

  it("entri strip memakai jenis ACS dan nama GenieACS dengan kalimat per mode", () => {
    expect(acsModeEntry("live")).toEqual({ kind: "ACS", name: "GenieACS", mode: "live", reason: acsModeSentence("live") });
    expect(acsModeEntry("dry_run").reason).toMatch(/^Simulasi:/);
    expect(acsModeEntry(null).mode).toBe("unknown");
  });
});
