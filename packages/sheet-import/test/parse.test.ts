/**
 * Pembacaan .xlsx dari bytes (jalur unggahan web): berkas sah terbaca sama dengan jalur CLI, berkas jahat ditolak
 * dengan kode yang tepat. Semua berkas dibuat dari data sintetis oleh generator di src/testing.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadWorkbook } from "../src/node";
import { parseWorkbookBytes, SheetParseError } from "../src/parse";
import { customerWorkbooks, hostileCases, minimalXlsx, oversizedFile, rawZip, sheetXml, workbookToXlsx } from "../src/testing";
import { workbookFrom, type Workbook } from "../src/workbook";

async function rejection(bytes: Uint8Array): Promise<SheetParseError> {
  try {
    await parseWorkbookBytes("uji.xlsx", bytes);
  } catch (e) {
    if (e instanceof SheetParseError) return e;
    throw e;
  }
  throw new Error("berkas seharusnya ditolak");
}

describe("parseWorkbookBytes: berkas sah", () => {
  const sample = (): Workbook =>
    workbookFrom("uji.xlsx", {
      Uji: [
        ["kode", "jumlah", "aktif", "tanggal"],
        ["A-1", 1500, true, new Date("2026-06-15T03:04:05Z")],
        ["A-2", 0, false, null],
      ],
      "Tab Dua": [["x"]],
    });

  it("membaca balik workbook yang ditulis workbookToXlsx", async () => {
    const parsed = await parseWorkbookBytes("uji.xlsx", workbookToXlsx(sample()));
    expect(parsed.sheetNames).toEqual(["Uji", "Tab Dua"]);
    expect(parsed.workbook.sheets.get("Uji")?.[1]).toEqual(["A-1", 1500, true, new Date("2026-06-15T03:04:05Z")]);
    expect(parsed.cells).toBeGreaterThan(8);
  });

  it("hasil dari bytes sama dengan hasil dari path (jalur CLI) untuk semua fixture sintetis", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omvi-parse-"));
    try {
      const fx = customerWorkbooks();
      for (const book of [fx.das, fx.dbAll, ...(fx.stock ? [fx.stock] : [])]) {
        const bytes = workbookToXlsx(book);
        const path = join(dir, book.file);
        writeFileSync(path, bytes);
        const fromBytes = await parseWorkbookBytes(book.file, bytes);
        const fromPath = await loadWorkbook(path);
        expect(fromBytes.workbook.file).toBe(fromPath.file);
        expect([...fromBytes.workbook.sheets.keys()]).toEqual([...fromPath.sheets.keys()]);
        for (const [name, rows] of fromPath.sheets) expect(fromBytes.workbook.sheets.get(name)).toEqual(rows);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("menerima bentuk tag kanonik dengan atribut tambahan seperti export Excel", async () => {
    const bytes = minimalXlsx('<row r="1" spans="1:2" x14ac:dyDescent="0.25" ht="15"><c r="A1" s="1" t="inlineStr"><is><t>ok</t></is></c><c r="B1"/></row>');
    const parsed = await parseWorkbookBytes("uji.xlsx", bytes);
    expect(parsed.workbook.sheets.get("Uji")?.[0]?.[0]).toBe("ok");
  });

  it("menerima export yang berisi gambar: <xdr:row> di xl/drawings adalah jangkar gambar, bukan baris sheet", async () => {
    const drawing =
      '<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:twoCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:row>3</xdr:row></xdr:from><xdr:to><xdr:col>4</xdr:col><xdr:row>12</xdr:row></xdr:to></xdr:twoCellAnchor></xdr:wsDr>';
    const bytes = minimalXlsx('<row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row>', { "xl/drawings/drawing1.xml": drawing });
    const parsed = await parseWorkbookBytes("uji.xlsx", bytes);
    expect(parsed.workbook.sheets.get("Uji")?.[0]?.[0]).toBe("ok");
  });

  it("menolak berkas di atas batas ukuran tanpa membukanya", async () => {
    const e = await rejection(oversizedFile());
    expect(e.code).toBe("file_too_large");
  });
});

describe("parseWorkbookBytes: berkas jahat", () => {
  for (const c of hostileCases()) {
    it(`menolak ${c.name} dengan kode ${c.expect}`, async () => {
      const e = await rejection(c.bytes);
      expect(e.code).toBe(c.expect);
      // Keterangan galat tidak boleh memuat isi sel
      expect(e.detail.length).toBeLessThan(200);
    });
  }

  it("memeriksa setiap bagian XML, bukan hanya lembar kerja pertama", async () => {
    const bytes = rawZip([
      { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
      { name: "xl/workbook.xml", data: new TextEncoder().encode("<workbook/>") },
      { name: "xl/worksheets/sheet9.xml", data: new TextEncoder().encode(sheetXml('<row r="1"><c r="ZZZZZZ1"/></row>')) },
    ]);
    expect((await rejection(bytes)).code).toBe("sheet_limits");
  });
});
