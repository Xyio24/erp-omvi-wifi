import { describe, expect, it } from "vitest";
import { Issues } from "../src/issues";
import { customerCode, dbm, length, localDate, number, text, url, wibInstant, yesNo } from "../src/values";
import { colIndex } from "../src/workbook";

describe("nilai sel", () => {
  it("teks: placeholder & spasi", () => {
    expect(text("  Tiang   Listrik ")).toBe("Tiang Listrik");
    expect(text("-")).toBeNull();
    expect(text("#N/A")).toBeNull();
    expect(text("")).toBeNull();
    expect(text(12)).toBe("12");
  });

  it("angka dari teks dengan koma desimal", () => {
    expect(number("1,5")).toBe(1.5);
    expect(number("-9.34")).toBe(-9.34);
    expect(number("10 meter")).toBeNull();
    expect(number(null)).toBeNull();
  });

  it("redaman: titik ganda diperbaiki, di luar rentang dibuang", () => {
    const issues = new Issues();
    expect(dbm(-19.674, issues, "X1")).toBe(-19.67);
    expect(dbm("-20..40", issues, "X2")).toBe(-20.4);
    expect(dbm("rusak", issues, "X3")).toBeNull();
    expect(dbm(-120, issues, "X4")).toBeNull();
    expect(dbm(null, issues, "X5")).toBeNull();
    expect(issues.list.map((i) => i.at)).toEqual(["X2", "X3", "X4"]);
    expect(issues.hasErrors).toBe(false);
  });

  it("panjang kabel: angka, teks bebas, nilai tidak wajar", () => {
    expect(length(170)).toEqual({ meters: 170, note: null, invalid: false });
    expect(length("pakai kabel patchcore")).toEqual({ meters: null, note: "pakai kabel patchcore", invalid: false });
    expect(length(-20.1)).toEqual({ meters: null, note: null, invalid: true });
    expect(length(null)).toEqual({ meters: null, note: null, invalid: false });
  });

  it("tanggal: Date dari xlsx, serial, teks bulan Indonesia", () => {
    expect(localDate(new Date("2026-07-16T20:20:00Z"))).toBe("2026-07-16");
    expect(localDate(46219.878)).toBe("2026-07-16");
    expect(localDate("19/Juli/2026")).toBe("2026-07-19");
    expect(localDate("kemarin")).toBeNull();
  });

  it("timestamp form dibaca sebagai WIB", () => {
    expect(wibInstant(new Date("2026-07-16T21:05:00Z"))?.toISOString()).toBe("2026-07-16T14:05:00.000Z");
    expect(wibInstant("2026-07-16")).toBeNull();
  });

  it("ID pelanggan, URL, ya/tidak", () => {
    expect(customerCode(123111)).toBe("123111");
    expect(customerCode("123111")).toBe("123111");
    expect(customerCode(1.5)).toBeNull();
    expect(customerCode("ABC")).toBeNull();
    expect(url("https://drive.example/abc")).toBe("https://drive.example/abc");
    expect(url("bukan link")).toBeNull();
    expect(yesNo("YA")).toBe(true);
    expect(yesNo("Tidak")).toBe(false);
    expect(yesNo("mungkin")).toBeNull();
  });

  it("huruf kolom ke indeks", () => {
    expect(colIndex("A")).toBe(0);
    expect(colIndex("Z")).toBe(25);
    expect(colIndex("AA")).toBe(26);
    expect(colIndex("AL")).toBe(37);
  });
});
