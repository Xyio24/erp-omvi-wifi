import { describe, expect, it } from "vitest";
import { monthNumber, parseSheetDate, sheetInstant, suspiciousDateReason } from "../src/sheet-dates";
import { sheetTime } from "../src/testing/fixtures";

describe("tanggal dari sel sheet", () => {
  it("semua nama bulan Indonesia & singkatannya dikenali", () => {
    const full = ["januari", "februari", "maret", "april", "mei", "juni", "juli", "agustus", "september", "oktober", "november", "desember"];
    full.forEach((name, i) => {
      const m = String(i + 1).padStart(2, "0");
      expect(parseSheetDate(`5/${name}/2026`), name).toBe(`2026-${m}-05`);
      expect(parseSheetDate(`5 ${name.toUpperCase()} 2026`), name).toBe(`2026-${m}-05`);
    });
    const abbr: [string, number][] = [
      ["jan", 1], ["feb", 2], ["mar", 3], ["apr", 4], ["mei", 5], ["jun", 6], ["jul", 7], ["agu", 8], ["agt", 8], ["ags", 8],
      ["sep", 9], ["sept", 9], ["okt", 10], ["nov", 11], ["nop", 11], ["des", 12],
    ];
    for (const [name, month] of abbr) expect(parseSheetDate(`7-${name}-2026`), name).toBe(`2026-${String(month).padStart(2, "0")}-07`);
    expect(monthNumber("Sept.")).toBe(9);
    expect(monthNumber("bukanbulan")).toBeNull();
  });

  it("format yang umum di sheet lama", () => {
    expect(parseSheetDate("28/Agustus/2026")).toBe("2026-08-28");
    expect(parseSheetDate("3 Agt 26")).toBe("2026-08-03");
    expect(parseSheetDate("Senin, 3 Nov 2026")).toBe("2026-11-03");
    expect(parseSheetDate("  12  desember   2026  ")).toBe("2026-12-12");
    expect(parseSheetDate("5/3/2026")).toBe("2026-03-05"); // hari/bulan/tahun
    expect(parseSheetDate("05-03-26")).toBe("2026-03-05");
    expect(parseSheetDate("Juni 9, 2026")).toBe("2026-06-09");
    expect(parseSheetDate("3 Nov 2026 14:35 WIB")).toBe("2026-11-03");
  });

  it("Date dan serial tanggal Excel", () => {
    expect(parseSheetDate(sheetTime("2026-08-28T23:30:00"))).toBe("2026-08-28"); // jam dinding sheet, bukan zona waktu
    expect(parseSheetDate(46262)).toBe("2026-08-28");
    expect(parseSheetDate("46262")).toBe("2026-08-28");
    expect(parseSheetDate(46262.75)).toBe("2026-08-28");
  });

  it("tidak valid -> null", () => {
    for (const bad of ["31/Februari/2026", "30/02/2026", "32 Jan 2026", "bukan tanggal", "", "   ", "-", "5 Xyz 2026"]) {
      expect(parseSheetDate(bad), String(bad)).toBeNull();
    }
    expect(parseSheetDate(null)).toBeNull();
    expect(parseSheetDate(true)).toBeNull();
    expect(parseSheetDate(12)).toBeNull(); // angka kecil bukan serial tanggal
    expect(parseSheetDate(1e9)).toBeNull();
    expect(parseSheetDate(new Date("invalid"))).toBeNull();
  });

  it("waktu bayar = jam dinding sheet dalam WIB", () => {
    expect(sheetInstant(sheetTime("2026-06-10T09:30:00"))?.toISOString()).toBe("2026-06-10T02:30:00.000Z");
    expect(sheetInstant("10/Juni/2026")?.toISOString()).toBe("2026-06-09T17:00:00.000Z");
    expect(sheetInstant(46262.5)?.toISOString()).toBe("2026-08-28T05:00:00.000Z");
    expect(sheetInstant("tidak ada")).toBeNull();
  });
});

describe("tanggal mencurigakan", () => {
  const today = "2026-12-14";
  it("wajar -> null", () => {
    expect(suspiciousDateReason("2026-12-01", today)).toBeNull();
    expect(suspiciousDateReason("2026-12-01", today, { prev: "2026-11-28", next: "2026-12-03" })).toBeNull();
  });
  it("tahun di masa depan (mis. 2028)", () => {
    expect(suspiciousDateReason("2028-08-28", today)).toMatch(/masa depan/);
    expect(suspiciousDateReason("2026-12-15", today)).toMatch(/masa depan/);
  });
  it("terlalu lama", () => {
    expect(suspiciousDateReason("2018-01-01", today)).toMatch(/terlalu lama/);
  });
  it("melompat jauh dari baris sebelum DAN sesudahnya", () => {
    expect(suspiciousDateReason("2026-03-01", today, { prev: "2026-11-28", next: "2026-12-03" })).toMatch(/jauh dari tanggal baris sekitarnya/);
    // cukup dekat dengan salah satu tetangga -> wajar (awal/akhir bulan berganti)
    expect(suspiciousDateReason("2026-10-20", today, { prev: "2026-10-18", next: "2026-12-03" })).toBeNull();
    // tanpa tetangga tidak bisa dibandingkan
    expect(suspiciousDateReason("2026-03-01", today, {})).toBeNull();
  });
});
