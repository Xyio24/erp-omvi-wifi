import { VOUCHER_STATUSES } from "@omvi/core";
import { describe, expect, it } from "vitest";
import { confirmModeOf, hotspotModeEntries, hotspotRouterMode, hotspotWriteMode, VOUCHER_STATUS_META } from "./modes";

const utama = { id: "r1", name: "Utama", liveMode: false };
const cadangan = { id: "r2", name: "Router Cadangan", liveMode: true };

describe("mode router voucher hotspot", () => {
  it("hanya dari routers[].liveMode: izin live = LIVE (hati-hati), mati = simulasi, tanpa data = tidak diketahui", () => {
    expect(hotspotRouterMode(utama)).toBe("dry_run");
    expect(hotspotRouterMode(cadangan)).toBe("live");
    expect(hotspotRouterMode(undefined)).toBe("unknown");
  });

  it("strip mode: satu entri per router, tanpa jenis ganda; tanpa router = undefined (Mode tidak diketahui)", () => {
    const entries = hotspotModeEntries([utama, cadangan])!;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ kind: "Router", name: "Utama", mode: "dry_run" });
    expect(entries[0]!.reason).toMatch(/^Simulasi/);
    expect(entries[1]).toMatchObject({ kind: "", name: "Router Cadangan", mode: "live" });
    expect(entries[1]!.reason).toContain("saklar global");
    expect(hotspotModeEntries([])).toBeUndefined();
    expect(hotspotModeEntries(undefined)).toBeUndefined();
  });

  it("mode gabungan: satu router LIVE membuat aksi LIVE", () => {
    expect(hotspotWriteMode([utama, cadangan])).toEqual({ mode: "live", device: "Router Cadangan" });
    expect(hotspotWriteMode([utama, cadangan], ["r1"])).toEqual({ mode: "dry_run", device: "Router Utama" });
    expect(hotspotWriteMode([utama, { ...cadangan, liveMode: false }])).toEqual({ mode: "dry_run", device: "2 router hotspot" });
  });

  it("router yang tidak dikenal atau data belum termuat: tidak diketahui, kecuali router lain sudah LIVE", () => {
    expect(hotspotWriteMode(undefined, ["r1"])).toEqual({ mode: "unknown", device: null });
    expect(hotspotWriteMode([utama], ["r9"])).toEqual({ mode: "unknown", device: null });
    expect(hotspotWriteMode([utama, cadangan], ["r2", "r9"])).toEqual({ mode: "live", device: "Router Cadangan" });
    expect(hotspotWriteMode([], [])).toEqual({ mode: "unknown", device: null });
  });

  it("opsi konfirmasi hanya bila mode diketahui", () => {
    expect(confirmModeOf({ mode: "live", device: "Router Cadangan" })).toEqual({ live: true, device: "Router Cadangan" });
    expect(confirmModeOf({ mode: "dry_run", device: "Router Utama" })).toEqual({ live: false, device: "Router Utama" });
    expect(confirmModeOf({ mode: "unknown", device: null })).toBeUndefined();
  });

  it("setiap status voucher punya label teks dan keluarga", () => {
    for (const s of VOUCHER_STATUSES) {
      expect(VOUCHER_STATUS_META[s].label.length).toBeGreaterThan(0);
      expect(VOUCHER_STATUS_META[s].family).toBeTruthy();
    }
    expect(VOUCHER_STATUS_META.synced.family).toBe("info");
    expect(VOUCHER_STATUS_META.disabled.glyph).toBe("lock");
    // "Sedang dipakai" dulu ungu (VOUCHER_STATUS_TONE): voucher yang berjalan normal adalah sukses
    expect(VOUCHER_STATUS_META.active.family).toBe("success");
  });
});
