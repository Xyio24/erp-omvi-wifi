import { describe, expect, it } from "vitest";
import { addMonthsToKey, dashboardAccess, fillMonthSeries, lastMonthKeys, percentOf } from "../src/dashboard";

describe("deret bulan", () => {
  it("addMonthsToKey melewati batas tahun", () => {
    expect(addMonthsToKey("2026-01", -1)).toBe("2025-12");
    expect(addMonthsToKey("2026-12", 1)).toBe("2027-01");
    expect(addMonthsToKey("2026-03", -14)).toBe("2025-01");
  });
  it("lastMonthKeys berakhir di bulan berjalan menurut Asia/Jakarta", () => {
    // 2026-11-30 18:00 UTC = 2026-12-01 01:00 WIB -> sudah Desember
    const keys = lastMonthKeys(3, new Date("2026-11-30T18:00:00Z"));
    expect(keys).toEqual(["2026-10", "2026-11", "2026-12"]);
    // 2026-11-30 16:59 UTC = 23:59 WIB -> masih November
    expect(lastMonthKeys(2, new Date("2026-11-30T16:59:00Z"))).toEqual(["2026-10", "2026-11"]);
  });
  it("lastMonthKeys 12 bulan", () => {
    const keys = lastMonthKeys(12, new Date("2026-12-15T00:00:00Z"));
    expect(keys[0]).toBe("2026-01");
    expect(keys[11]).toBe("2026-12");
  });
  it("fillMonthSeries mengisi 0", () => {
    expect(fillMonthSeries(["2026-10", "2026-11", "2026-12"], [{ month: "2026-11", value: 5 }])).toEqual([0, 5, 0]);
  });
});

describe("percentOf", () => {
  it("penyebut 0 = 0", () => expect(percentOf(3, 0)).toBe(0));
  it("1 desimal", () => expect(percentOf(1, 3)).toBe(33.3));
});

describe("dashboardAccess", () => {
  it("owner dan super_admin melihat semuanya", () => {
    expect(Object.values(dashboardAccess(["owner"])).every(Boolean)).toBe(true);
    expect(Object.values(dashboardAccess(["super_admin"])).every(Boolean)).toBe(true);
  });
  it("kasir tanpa kas/laba dan kinerja teknisi", () => {
    expect(dashboardAccess(["kasir"])).toEqual({ business: true, revenue: true, cash: false, technicians: false, network: false });
  });
  it("noc: jaringan, hitungan pelanggan, dan pendapatan/MRR/tunggakan (keputusan owner #101), tanpa kas/laba", () => {
    expect(dashboardAccess(["noc"])).toEqual({ business: true, revenue: true, cash: false, technicians: false, network: true });
  });
  it("teknisi tidak melihat apa pun", () => {
    expect(Object.values(dashboardAccess(["teknisi"])).some(Boolean)).toBe(false);
  });
  it("admin melihat semuanya", () => {
    expect(Object.values(dashboardAccess(["admin"])).every(Boolean)).toBe(true);
  });
});
