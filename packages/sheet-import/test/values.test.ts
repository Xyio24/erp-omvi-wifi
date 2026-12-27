import { describe, expect, it } from "vitest";
import { Issues } from "../src/issues";
import { matchOntModel, modelKey } from "../src/ont-models";
import { customerCode, dbm, gponSn, isBlank, length, localDate, msisdn, number, rupiah, text, url, wibInstant, yesNo } from "../src/values";
import { colIndex, colLetters, findHeaderColumn, findOptionalWorkbook, findWorkbook, workbookFrom } from "../src/workbook";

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

  it("huruf kolom ke indeks dan sebaliknya", () => {
    expect(colIndex("A")).toBe(0);
    expect(colIndex("Z")).toBe(25);
    expect(colIndex("AA")).toBe(26);
    expect(colIndex("AL")).toBe(37);
    for (const letters of ["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]) expect(colLetters(colIndex(letters))).toBe(letters);
    expect(() => colLetters(-1)).toThrow();
  });

  it("sel kosong berbeda dengan placeholder", () => {
    expect(isBlank(null)).toBe(true);
    expect(isBlank("   ")).toBe(true);
    expect(isBlank("-")).toBe(false);
    expect(isBlank(0)).toBe(false);
  });

  it("nomor telepon: angka, teks berformat, tidak valid", () => {
    expect(msisdn(81200000001)).toEqual({ value: "6281200000001", invalid: false });
    expect(msisdn("0812-0000-0002")).toEqual({ value: "6281200000002", invalid: false });
    expect(msisdn("-")).toEqual({ value: null, invalid: false });
    expect(msisdn("12345")).toEqual({ value: null, invalid: true });
  });

  it("GPON SN dinormalisasi; isian aneh ditandai tidak valid", () => {
    expect(gponSn(" sn: zteg00000001 ")).toEqual({ value: "ZTEG00000001", invalid: false });
    expect(gponSn(null)).toEqual({ value: null, invalid: false });
    expect(gponSn("belum ada")).toEqual({ value: null, invalid: true });
  });

  it("nominal rupiah dari angka & teks", () => {
    expect(rupiah(150000)).toBe(150000);
    expect(rupiah("Rp150.000")).toBe(150000);
    expect(rupiah("-")).toBeNull();
  });

  it("kolom header dicari dari teksnya", () => {
    const rows = [[], [null, "Nama", "Ikut Program Cashback?"]];
    expect(findHeaderColumn(rows, 2, "cashback")).toBe("C");
    expect(findHeaderColumn(rows, 2, "alamat")).toBeNull();
    expect(findHeaderColumn(rows, 9, "nama")).toBeNull();
  });

  it("workbook pelengkap boleh tidak ada, tetapi tidak boleh ganda", () => {
    const a = workbookFrom("a.xlsx", { Satu: [] });
    const b = workbookFrom("b.xlsx", { Dua: [] });
    expect(findOptionalWorkbook([a, b], ["Dua"], "B")).toBe(b);
    expect(findOptionalWorkbook([a], ["Dua"], "B")).toBeNull();
    expect(() => findWorkbook([a], ["Dua"], "B")).toThrow(/tidak ditemukan/);
    expect(() => findOptionalWorkbook([b, workbookFrom("c.xlsx", { Dua: [] })], ["Dua"], "B")).toThrow(/ganda/);
  });
});

describe("pencocokan model ONT", () => {
  const models = [
    { name: "ZTE F609 - V3", prefix: "F609V3" },
    { name: "ZTE F670L - 5G", prefix: "F670L" },
    { name: "HUAWEI HG8145V5", prefix: "HGV5" },
    { name: "HUAWEI EG8145V5", prefix: "EGV5" },
  ];

  it("nama persis tanpa peduli spasi & tanda baca, atau prefix kode aset", () => {
    expect(modelKey("ZTE F609 - V3")).toBe("ztef609v3");
    expect(matchOntModel("zte f609-v3", models)?.prefix).toBe("F609V3");
    expect(matchOntModel("F670L", models)?.name).toBe("ZTE F670L - 5G");
  });

  it("akhiran nama yang unik; ambigu, terlalu pendek atau tidak dikenal -> null", () => {
    expect(matchOntModel("HG8145V5", models)?.prefix).toBe("HGV5");
    expect(matchOntModel("8145V5", models)).toBeNull();
    expect(matchOntModel("V3", models)).toBeNull();
    expect(matchOntModel("Fiberhome HG6145F", models)).toBeNull();
    expect(matchOntModel(null, models)).toBeNull();
  });
});
