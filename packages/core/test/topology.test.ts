import { describe, expect, it } from "vitest";
import {
  MAX_CUSTOMERS_PER_PON,
  buildAreaPortCode,
  buildOdpCode,
  buildRkCode,
  freePorts,
  oltInterfaceName,
  onuInterfaceName,
  parseTopologyCode,
  ponCodeToCli,
} from "../src";

describe("kode topologi (rumus Dashbord Distribusi)", () => {
  it("membentuk kode port area, RK, dan ODP seperti di sheet", () => {
    expect(buildAreaPortCode("deng", "1.1.1")).toBe("DENG 1.1.1");
    expect(buildRkCode("DENG", "1.1.1", 1)).toBe("DENG 1.1.1.1");
    expect(buildRkCode("DENG", "1.1.1", 2)).toBe("DENG 1.1.1.2");
    expect(buildOdpCode("DENG 1.1.1.1", 3)).toBe("DENG 1.1.1.1.3");
  });

  it("menolak RK ke-3 (splitter area 1:2) dan port RK di luar 1-8", () => {
    expect(() => buildRkCode("DENG", "1.1.1", 3)).toThrow();
    expect(() => buildOdpCode("DENG 1.1.1.1", 9)).toThrow();
    expect(() => buildOdpCode("DENG 1.1.1.1", 0)).toThrow();
    expect(() => buildOdpCode("DENG 1.1.1.1.3", 1)).toThrow(/Bukan kode RK/);
  });

  it("kapasitas maksimal per PON = 2 x 8 x 8", () => {
    expect(MAX_CUSTOMERS_PER_PON).toBe(128);
  });

  it("parse kode ODP kembali ke komponennya", () => {
    expect(parseTopologyCode("DENG 1.1.1.1.3")).toEqual({ level: "odp", areaShort: "DENG", ponCode: "1.1.1", rkNo: 1, rkPort: 3 });
    expect(parseTopologyCode("DENG 1.1.1.2")).toEqual({ level: "rk", areaShort: "DENG", ponCode: "1.1.1", rkNo: 2 });
    expect(parseTopologyCode("DENG 1.1.1")).toEqual({ level: "area", areaShort: "DENG", ponCode: "1.1.1" });
  });

  it("nama interface ZTE C320 sama dengan template registrasi", () => {
    expect(ponCodeToCli("1.1.1")).toBe("1/1/1");
    expect(oltInterfaceName("1.1.1")).toBe("gpon-olt_1/1/1");
    expect(onuInterfaceName("1.1.1", 22)).toBe("gpon-onu_1/1/1:22");
  });

  it("menghitung port kosong", () => {
    expect(freePorts([1, 2, 3, 5], 8)).toEqual([4, 6, 7, 8]);
    expect(freePorts([1, 2, 3, 4, 5, 6, 7, 8], 8)).toEqual([]);
  });
});
