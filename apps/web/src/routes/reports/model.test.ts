import { describe, expect, it } from "vitest";
import { formatReportCell } from "./format";
import { reportFilterCount, reportParams, reportPeriodSentence } from "./model";

const AREA = "11111111-1111-4111-8111-111111111111";
const PKG = "22222222-2222-4222-8222-222222222222";

describe("reportParams", () => {
  it("hanya mengirim filter yang dipakai laporan", () => {
    const search = { report: "receivables" as const, from: "2026-01", to: "2026-06", asOf: "2026-06-30", area: AREA, package: PKG };
    expect(reportParams({ id: "receivables", usesPeriod: false, filters: ["area"] }, search)).toEqual({
      id: "receivables",
      from: undefined,
      to: undefined,
      asOf: "2026-06-30",
      areaId: AREA,
      packageId: undefined,
    });
  });

  it("laporan berperiode membawa bulan awal dan akhir", () => {
    const p = reportParams({ id: "revenue", usesPeriod: true, filters: ["area", "package"] }, { report: "revenue", from: "2026-01", to: "2026-03" });
    expect(p).toMatchObject({ from: "2026-01", to: "2026-03", areaId: undefined, packageId: undefined });
  });
});

describe("reportFilterCount", () => {
  it("menghitung filter yang diisi sendiri, bukan bawaan", () => {
    expect(reportFilterCount({ usesPeriod: true, filters: [] }, { report: "revenue" })).toBe(0);
    expect(reportFilterCount({ usesPeriod: true, filters: ["area"] }, { report: "revenue", from: "2026-01", area: AREA })).toBe(2);
  });

  it("filter yang tidak dipakai laporan tidak dihitung", () => {
    expect(reportFilterCount({ usesPeriod: false, filters: [] }, { report: "inventory", from: "2026-01", package: PKG, asOf: "2026-02-01" })).toBe(1);
  });
});

describe("reportPeriodSentence", () => {
  it("menulis periode dan tanggal acuan dengan nama bulan Indonesia", () => {
    expect(reportPeriodSentence({ from: "2026-07-01", to: "2026-12-31" }, "2026-12-18")).toBe("Periode 01 Jul 2026 sampai 31 Des 2026, data per 18 Des 2026.");
  });

  it("laporan per tanggal tanpa periode", () => {
    expect(reportPeriodSentence(null, "2026-12-18")).toBe("Data per 18 Des 2026.");
  });

  it("tidak memakai frasa label filter supaya teks label tetap unik di halaman", () => {
    expect(reportPeriodSentence(null, "2026-12-18").toLowerCase()).not.toContain("per tanggal");
  });
});

describe("formatReportCell", () => {
  it("memformat sesuai jenis kolom", () => {
    expect(formatReportCell(120000, { type: "money" })).toMatch(/^Rp\s?120\.000$/);
    expect(formatReportCell(12.34, { type: "percent" })).toBe("12,3%");
    expect(formatReportCell("2026-12-07", { type: "date" })).toBe("07/12/2026");
    expect(formatReportCell(null, { type: "integer" })).toBe("–");
  });
});
