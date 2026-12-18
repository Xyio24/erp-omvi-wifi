import { describe, expect, it } from "vitest";
import { canDeleteTopology, canEditTopology, oltDeviceName, oltEffectiveMode } from "./access";

describe("akses topologi", () => {
  it("ubah: admin, NOC, owner, super_admin; peran lain hanya membaca", () => {
    for (const r of ["admin", "noc", "owner", "super_admin"]) expect(canEditTopology([r]), r).toBe(true);
    for (const r of ["kasir", "sales", "teknisi", "keuangan"]) expect(canEditTopology([r]), r).toBe(false);
  });

  it("hapus RK/ODP: admin (dan owner/super_admin), bukan NOC", () => {
    expect(canDeleteTopology(["admin"])).toBe(true);
    expect(canDeleteTopology(["noc"])).toBe(false);
  });
});

describe("mode efektif OLT", () => {
  it("nama perangkat tidak menggandakan kata OLT", () => {
    expect(oltDeviceName("OLT Contoh")).toBe("OLT Contoh");
    expect(oltDeviceName("Pusat")).toBe("OLT Pusat");
  });

  const olt = { id: "olt-1", liveMode: true };
  it("saklar OLT mati = simulasi, tanpa perlu data mode", () => {
    expect(oltEffectiveMode({ ...olt, liveMode: false }, undefined).mode).toBe("dry_run");
  });
  it("saklar OLT menyala tetapi data mode tidak ada (peran tanpa akses) = tidak diketahui", () => {
    expect(oltEffectiveMode(olt, undefined).mode).toBe("unknown");
  });
  it("saklar global simulasi mengalahkan saklar OLT", () => {
    const modes = { olts: [{ id: "olt-1", name: "OLT Contoh", effectiveMode: "dry_run" as const }], routers: [], anyLive: false };
    const r = oltEffectiveMode(olt, modes);
    expect(r.mode).toBe("dry_run");
    expect(r.reason).toMatch(/simulasi global/);
  });
  it("live hanya bila mode efektif live", () => {
    const modes = { olts: [{ id: "olt-1", name: "OLT Contoh", effectiveMode: "live" as const }], routers: [], anyLive: true };
    expect(oltEffectiveMode(olt, modes).mode).toBe("live");
  });
});
