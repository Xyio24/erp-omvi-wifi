/**
 * Penulis xlsx minimal untuk tes: mengubah Workbook sintetis (sel teks, angka, boolean, tanggal) menjadi byte
 * .xlsx yang sah, tanpa menyentuh disk. Dipakai tes paritas (jalur byte vs jalur berkas), golden CLI, tes API,
 * dan E2E. Berkas biner tidak boleh di-commit (.dockerignore mengecualikan semua berkas .xlsx), jadi semuanya
 * dibangkitkan dari kode.
 *
 * Teks ditulis sebagai inline string; tanggal sebagai serial Excel UTC dengan format tanggal-jam, sama dengan
 * cara pembaca mengembalikan tanggal (UTC).
 */
import { strToU8, zipSync } from "fflate";
import type { Cell, Workbook } from "../workbook";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Karakter kontrol yang tidak boleh ada di XML 1.0 dibuang; sisanya di-escape. */
export function xmlText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 0 -> "A", 25 -> "Z", 26 -> "AA". */
function columnName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const EXCEL_EPOCH_OFFSET_DAYS = 25569; // 1970-01-01 dalam serial Excel

function cellXml(ref: string, value: Cell): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    const serial = value.getTime() / 86_400_000 + EXCEL_EPOCH_OFFSET_DAYS;
    return Number.isFinite(serial) ? `<c r="${ref}" s="1"><v>${serial}</v></c>` : "";
  }
  if (typeof value === "number") return Number.isFinite(value) ? `<c r="${ref}"><v>${value}</v></c>` : "";
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
}

function sheetXml(rows: readonly (readonly Cell[])[]): string {
  const lines: string[] = [];
  rows.forEach((row, i) => {
    const cells = row.map((cell, c) => cellXml(`${columnName(c)}${i + 1}`, cell)).join("");
    if (cells) lines.push(`<row r="${i + 1}">${cells}</row>`);
  });
  return `${HEAD}<worksheet xmlns="${MAIN_NS}"><sheetData>${lines.join("")}</sheetData></worksheet>`;
}

const STYLES_XML = `${HEAD}<styleSheet xmlns="${MAIN_NS}">
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Susun .xlsx dari daftar tab (nama tab, baris). */
export function sheetsToXlsx(sheets: readonly { name: string; rows: readonly (readonly Cell[])[] }[]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
        .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join("")}</Types>`,
    ),
    "_rels/.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `${HEAD}<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets>${sheets
        .map((s, i) => `<sheet name="${xmlText(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join("")}<Relationship Id="rId${sheets.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(STYLES_XML),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.rows));
  });
  return zipSync(files, { level: 6 });
}

/** Workbook sintetis -> byte .xlsx. */
export function workbookToXlsx(book: Workbook): Uint8Array {
  return sheetsToXlsx([...book.sheets].map(([name, rows]) => ({ name, rows })));
}
