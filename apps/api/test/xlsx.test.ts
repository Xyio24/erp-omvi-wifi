/** Uji penulis XLSX: bisa dibaca kembali oleh read-excel-file, angka tetap angka, teks berbahaya aman. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import readExcelFile from "read-excel-file/node";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildXlsx, columnLetter, xmlEscape } from "../src/lib/xlsx";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "omvi-xlsx-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function roundTrip(name: string, sheets: Parameters<typeof buildXlsx>[0]) {
  const path = join(dir, name);
  await writeFile(path, buildXlsx(sheets));
  return readExcelFile(path);
}

describe("penulis XLSX", () => {
  it("huruf kolom", () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual(["A", "B", "Z", "AA", "AB", "AZ", "BA", "ZZ", "AAA"]);
  });

  it("escape XML dan buang karakter kontrol", () => {
    expect(xmlEscape(`a<b>&"c"\u0001d`)).toBe("a&lt;b&gt;&amp;&quot;c&quot;d");
  });

  it("dua sheet: judul, teks, angka, kosong dan baris total terbaca kembali", async () => {
    const sheets = await roundTrip("dua.xlsx", [
      {
        name: "Pendapatan",
        columns: [
          { label: "Bulan", type: "text" },
          { label: "Total", type: "money" },
          { label: "Tertagih", type: "percent" },
        ],
        rows: [
          ["Jan 2019", 200000, 100],
          ["Feb 2019", 300000, 33.3],
          ["Mar 2019", null, null],
        ],
        totals: ["Total", 500000, null],
        notes: ["Catatan uji"],
      },
      { name: "Kosong", columns: [{ label: "Kolom", type: "text" }], rows: [] },
    ]);
    expect(sheets.map((s) => s.sheet)).toEqual(["Pendapatan", "Kosong"]);
    const first = sheets[0]!.data;
    expect(first[0]).toEqual(["Bulan", "Total", "Tertagih"]);
    expect(first[1]).toEqual(["Jan 2019", 200000, 100]);
    expect(first[2]![1]).toBe(300000);
    expect(first[2]![2]).toBeCloseTo(33.3);
    expect(first[3]![0]).toBe("Mar 2019");
    expect(first[3]![1] ?? null).toBeNull();
    expect(first[4]).toEqual(["Total", 500000, null]);
    expect(first.at(-1)![0]).toBe("Catatan uji");
    expect(sheets[1]!.data).toEqual([["Kolom"]]);
  });

  it("teks berawalan rumus tetap teks (inline string, bukan rumus)", async () => {
    const path = join(dir, "rumus.xlsx");
    const bytes = buildXlsx([{ name: "S", columns: [{ label: "Nama", type: "text" }], rows: [["=HYPERLINK(\"http://x\")"], ["<b>&</b>"]] }]);
    await writeFile(path, bytes);
    const files = unzipSync(bytes);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain("t=\"inlineStr\"");
    const sheets = await readExcelFile(path);
    expect(sheets[0]!.data[1]).toEqual(['=HYPERLINK("http://x")']);
    expect(sheets[0]!.data[2]).toEqual(["<b>&</b>"]);
  });

  it("struktur zip memuat bagian wajib dan menolak nol sheet", () => {
    const files = unzipSync(buildXlsx([{ name: "A", columns: [{ label: "x", type: "integer" }], rows: [[1]] }]));
    expect(Object.keys(files).sort()).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"]);
    expect(() => buildXlsx([])).toThrow();
  });
});
