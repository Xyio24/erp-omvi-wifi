import { describe, expect, it } from "vitest";
import { canSeeDeviceModes, deviceModeEntries, liveSummary, type DeviceModes } from "./device-modes";

const DATA: DeviceModes = {
  olts: [
    { id: "o1", name: "OLT Contoh", effectiveMode: "dry_run" },
    { id: "o2", name: "OLT Uji", effectiveMode: "live" },
  ],
  routers: [{ id: "r1", name: "Router Contoh", liveMode: false }],
  anyLive: true,
};

describe("device-modes", () => {
  it("hanya owner, super_admin, admin, dan noc yang memicu permintaan", () => {
    expect(canSeeDeviceModes(["owner"])).toBe(true);
    expect(canSeeDeviceModes(["kasir", "noc"])).toBe(true);
    expect(canSeeDeviceModes(["kasir"])).toBe(false);
    expect(canSeeDeviceModes(["sales", "teknisi"])).toBe(false);
    expect(canSeeDeviceModes(undefined)).toBe(false);
  });

  it("entri strip mode per perangkat", () => {
    expect(deviceModeEntries(DATA)).toEqual([
      { kind: "OLT", name: "OLT Contoh", mode: "dry_run" },
      { kind: "OLT", name: "OLT Uji", mode: "live" },
      { kind: "Router", name: "Router Contoh", mode: "dry_run" },
    ]);
    expect(deviceModeEntries(DATA, { liveOnly: true })).toEqual([{ kind: "OLT", name: "OLT Uji", mode: "live" }]);
    expect(deviceModeEntries(undefined)).toEqual([]);
  });

  it("teks chip LIVE hanya saat ada perangkat LIVE", () => {
    expect(liveSummary(DATA)).toBe("LIVE: OLT Uji");
    expect(liveSummary({ olts: [], routers: [{ id: "r", name: "Utama", liveMode: true }], anyLive: true })).toBe("LIVE: Router Utama");
    expect(liveSummary({ ...DATA, anyLive: false })).toBeNull();
    expect(
      liveSummary({ olts: [], routers: [{ id: "a", name: "A", liveMode: true }, { id: "b", name: "B", liveMode: true }], anyLive: true }),
    ).toBe("LIVE: 2 perangkat");
    expect(liveSummary(undefined)).toBeNull();
  });
});
