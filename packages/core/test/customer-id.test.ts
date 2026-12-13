import { describe, expect, it } from "vitest";
import { DEFAULT_CUSTOMER_ID_STRATEGY, issueCustomerId, legacyOdpPortStrategy } from "../src";

/** Contoh sintetis: kode ODP + port -> ID yang diharapkan (digit kode ODP + nomor port). */
const CASES: Array<[odpCode: string, odpPort: number, expected: string]> = [
  ["DENG 1.1.1.1.1", 1, "111111"],
  ["DENG 1.1.1.1.2", 4, "111124"],
  ["DENG 1.1.1.1.3", 7, "111137"],
  ["DENG 1.1.1.2.8", 8, "111288"],
  ["ABC 1.1.2.1.4", 2, "112142"],
  ["XY1 2.1.3.2.1", 5, "213215"],
];

/** ID yang dianggap sudah pernah dipakai di ODP DENG 1.1.1.1.3 (fiktif). */
const TAKEN_ODP_3 = ["111131", "111132", "111135", "111137"];

describe("ID pelanggan skema lama (Form Input Pelanggan D20)", () => {
  it("menghasilkan ID = digit kode ODP + nomor port", () => {
    for (const [odpCode, odpPort, expected] of CASES) {
      expect(legacyOdpPortStrategy.generate({ odpCode, odpPort })).toBe(expected);
    }
  });

  it("contoh WO.Pasng Baru: DENG 1.1.1.1.4 port 5 -> 111145", () => {
    expect(legacyOdpPortStrategy.generate({ odpCode: "DENG 1.1.1.1.4", odpPort: 5 })).toBe("111145");
  });

  it("menolak port di luar 1-8", () => {
    expect(() => legacyOdpPortStrategy.generate({ odpCode: "DENG 1.1.1.1.3", odpPort: 9 })).toThrow();
  });

  it("memberi peringatan bila kode PON punya komponen 2 digit (potensi ambigu)", () => {
    const w = legacyOdpPortStrategy.warnings!({ odpCode: "DENG 1.1.11.1.3", odpPort: 2 });
    expect(w.join(" ")).toMatch(/ambigu/);
    expect(legacyOdpPortStrategy.warnings!({ odpCode: "DENG 1.1.1.1.3", odpPort: 2 })).toEqual([]);
  });

  it("menolak menerbitkan ID yang sudah pernah dipakai (port dipakai ulang)", async () => {
    const taken = new Set(TAKEN_ODP_3);
    const r = await issueCustomerId(DEFAULT_CUSTOMER_ID_STRATEGY, { odpCode: "DENG 1.1.1.1.3", odpPort: 7 }, (id) => taken.has(id));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("COLLISION");
      expect(r.id).toBe("111137");
    }
  });

  it("menerbitkan ID untuk port yang belum pernah dipakai", async () => {
    const taken = new Set(TAKEN_ODP_3);
    const r = await issueCustomerId(DEFAULT_CUSTOMER_ID_STRATEGY, { odpCode: "DENG 1.1.1.1.3", odpPort: 6 }, (id) => taken.has(id));
    expect(r).toEqual({ ok: true, id: "111136", strategy: "legacy-odp-port", warnings: [] });
  });

  it("strategi yang tidak dikenal ditolak", async () => {
    await expect(issueCustomerId("tidak-ada", { odpCode: "DENG 1.1.1.1.4", odpPort: 6 }, () => false)).rejects.toThrow();
  });
});
