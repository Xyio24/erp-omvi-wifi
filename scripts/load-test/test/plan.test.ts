import { describe, expect, it } from "vitest";
import { intFlag, parseFlags, strFlag } from "../src/args";
import { withDatabase } from "../src/db-url";
import { estimateSampleRows, LOAD_SIZES, makePlan, MAX_CUSTOMERS, MIN_CUSTOMERS } from "../src/plan";
import { formatMs, P95_TARGET_MS, percentile, summarize } from "../src/stats";

describe("makePlan", () => {
  it("bawaan 2.000 pelanggan, 100 per area, jangkar dibulatkan ke menit", () => {
    const p = makePlan({ anchor: "2026-12-15T10:07:42.500Z" });
    expect(p.customers).toBe(LOAD_SIZES.small);
    expect(p.areas).toBe(20);
    expect(p.anchor).toBe("2026-12-15T10:07:00.000Z");
    expect(p.paymentMonths).toBe(12);
    expect(p.sampleDays).toBe(7);
    expect(p.openAlarms).toBe(20);
    expect(p.psbWorkOrders + p.faultWorkOrders).toBe(1500);
  });

  it("skala besar 10.000: area, tiket, alarm, percakapan ikut membesar", () => {
    const p = makePlan({ customers: LOAD_SIZES.large });
    expect(p).toMatchObject({ areas: 100, tickets: 1250, openAlarms: 100, clearedAlarms: 1000, conversations: 500 });
  });

  it("area dibulatkan ke atas: tiap pelanggan punya port ODP (kapasitas 128 per area)", () => {
    for (const n of [10, 99, 100, 101, 2_555, MAX_CUSTOMERS]) {
      const p = makePlan({ customers: n });
      expect(p.areas * 128).toBeGreaterThanOrEqual(n);
    }
  });

  it("menolak masukan di luar batas", () => {
    expect(() => makePlan({ customers: MIN_CUSTOMERS - 1 })).toThrow(/Jumlah pelanggan/);
    expect(() => makePlan({ customers: MAX_CUSTOMERS + 1 })).toThrow(/Jumlah pelanggan/);
    expect(() => makePlan({ customers: 12.5 })).toThrow(/Jumlah pelanggan/);
    expect(() => makePlan({ sampleIntervalMin: 0 })).toThrow(/Interval/);
    expect(() => makePlan({ sampleDays: 31 })).toThrow(/Hari sampel/);
    expect(() => makePlan({ paymentMonths: 37 })).toThrow(/Bulan pembayaran/);
    expect(() => makePlan({ seed: "a b" })).toThrow(/Benih/);
    expect(() => makePlan({ seed: "x'; drop table customers; --" })).toThrow(/Benih/);
    expect(() => makePlan({ anchor: "bukan tanggal" })).toThrow(/Jangkar/);
  });

  it("perkiraan jumlah baris sampel masuk akal dan turun bila interval diperlebar", () => {
    const dense = estimateSampleRows(makePlan({ customers: 2000, sampleIntervalMin: 5 }));
    const sparse = estimateSampleRows(makePlan({ customers: 2000, sampleIntervalMin: 30 }));
    expect(dense).toBeGreaterThan(sparse);
    expect(sparse).toBeGreaterThan(100_000);
  });
});

describe("argumen & URL", () => {
  it("parseFlags: --k=v, --k v, bendera tunggal, argumen posisi", () => {
    const { flags, positional } = parseFlags(["sisa", "--customers=2000", "--seed", "abc", "--reset"]);
    expect(intFlag(flags, "customers")).toBe(2000);
    expect(strFlag(flags, "seed")).toBe("abc");
    expect(flags.get("reset")).toBe(true);
    expect(positional).toEqual(["sisa"]);
    expect(() => intFlag(parseFlags(["--customers", "dua"]).flags, "customers")).toThrow(/bilangan bulat/);
    expect(() => strFlag(parseFlags(["--seed"]).flags, "seed")).toThrow(/perlu nilai/);
    expect(strFlag(flags, "tidak-ada")).toBeUndefined();
  });

  it("withDatabase mengganti nama database saja", () => {
    expect(withDatabase("postgres://u:p@localhost:5442/omvi", "x_load")).toBe("postgres://u:p@localhost:5442/x_load");
  });
});

describe("statistik latensi", () => {
  it("persentil nearest-rank", () => {
    const data = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(data, 50)).toBe(50);
    expect(percentile(data, 95)).toBe(95);
    expect(percentile(data, 99)).toBe(99);
    expect(percentile(data, 100)).toBe(100);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNaN();
  });

  it("summarize: urut, rata-rata, rps; galat tidak masuk latensi", () => {
    const s = summarize([30, 10, 20, 40], 2, 2000);
    expect(s).toMatchObject({ count: 4, errors: 2, p50: 20, p95: 40, max: 40, mean: 25, rps: 2 });
    expect(summarize([], 3, 1000).count).toBe(0);
    expect(P95_TARGET_MS).toBe(500);
    expect(formatMs(12.345)).toBe("12.3");
    expect(formatMs(345.6)).toBe("346");
    expect(formatMs(Number.NaN)).toBe("-");
  });
});
