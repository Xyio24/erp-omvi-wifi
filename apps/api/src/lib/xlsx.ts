/**
 * Penulis XLSX minimal (satu atau beberapa sheet, teks + angka, judul tebal, lebar kolom otomatis) di atas
 * fflate (zip murni JavaScript, tanpa dependensi dan tanpa skrip instalasi). Teks ditulis sebagai inline
 * string sehingga isi sel tidak pernah dianggap rumus oleh Excel.
 */
import type { ReportCell, ReportColumnType } from "@omvi/core";
import { strToU8, zipSync } from "fflate";

export interface XlsxSheet {
  name: string;
  columns: { label: string; type: ReportColumnType }[];
  /** Baris data; panjang tiap baris = jumlah kolom. */
  rows: ReportCell[][];
  /** Baris total (ditebalkan) atau null. */
  totals?: ReportCell[] | null;
  /** Catatan di bawah tabel (satu baris teks per elemen). */
  notes?: string[];
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Karakter kontrol yang tidak boleh ada di XML 1.0 dibuang; sisanya di-escape. */
export function xmlEscape(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Indeks gaya (cellXfs) per jenis kolom; urutan harus sama dengan STYLES_XML. */
const STYLE_INDEX: Record<ReportColumnType | "header" | "bold" | "boldMoney" | "boldDecimal" | "boldPercent" | "boldInteger", number> = {
  text: 0,
  date: 0,
  integer: 1,
  money: 2,
  decimal: 3,
  percent: 4,
  header: 5,
  bold: 6,
  boldInteger: 7,
  boldMoney: 8,
  boldDecimal: 9,
  boldPercent: 10,
};

const STYLES_XML = `${XML_HEAD}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="0.0"/><numFmt numFmtId="165" formatCode="0.0&quot;%&quot;"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="11">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="1" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
<xf numFmtId="3" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** "A", "B", ..., "Z", "AA" untuk indeks kolom berbasis 0. */
export function columnLetter(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function cellXml(ref: string, value: ReportCell, style: number): string {
  if (value === null || value === undefined) return style ? `<c r="${ref}" s="${style}"/>` : "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    return `<c r="${ref}" s="${style}"><v>${value}</v></c>`;
  }
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}

function sheetXml(sheet: XlsxSheet): string {
  const colCount = sheet.columns.length;
  const widths = sheet.columns.map((c, i) => {
    let longest = c.label.length;
    for (const r of sheet.rows) {
      const v = r[i];
      const len = v === null || v === undefined ? 0 : typeof v === "number" ? (c.type === "money" ? String(Math.round(v)).length + 3 : String(v).length) : v.length;
      if (len > longest) longest = len;
    }
    return Math.min(60, Math.max(10, longest + 2));
  });
  const lines: string[] = [];
  let rowNo = 1;
  const pushRow = (cells: string[]) => {
    lines.push(`<row r="${rowNo}">${cells.join("")}</row>`);
    rowNo++;
  };
  pushRow(sheet.columns.map((c, i) => cellXml(`${columnLetter(i)}${rowNo}`, c.label, STYLE_INDEX.header)));
  for (const r of sheet.rows) pushRow(sheet.columns.map((c, i) => cellXml(`${columnLetter(i)}${rowNo}`, r[i] ?? null, STYLE_INDEX[c.type])));
  if (sheet.totals) {
    const boldOf = (t: ReportColumnType) =>
      t === "money" ? STYLE_INDEX.boldMoney : t === "integer" ? STYLE_INDEX.boldInteger : t === "decimal" ? STYLE_INDEX.boldDecimal : t === "percent" ? STYLE_INDEX.boldPercent : STYLE_INDEX.bold;
    pushRow(sheet.columns.map((c, i) => cellXml(`${columnLetter(i)}${rowNo}`, sheet.totals![i] ?? null, boldOf(c.type))));
  }
  if (sheet.notes?.length) {
    rowNo++; // baris kosong pemisah
    for (const n of sheet.notes) pushRow([cellXml(`A${rowNo}`, n, 0)]);
  }
  const lastRef = `${columnLetter(Math.max(0, colCount - 1))}${Math.max(1, rowNo - 1)}`;
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastRef}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${lines.join("")}</sheetData></worksheet>`;
}

/** Bangun berkas XLSX dari satu atau beberapa sheet. Nama sheet harus sudah valid (lihat safeSheetName). */
export function buildXlsx(sheets: XlsxSheet[]): Uint8Array {
  if (!sheets.length) throw new Error("XLSX membutuhkan minimal satu sheet");
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
        .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join("")}</Types>`,
    ),
    "_rels/.rels": strToU8(
      `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(STYLES_XML),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s));
  });
  return zipSync(files, { level: 6 });
}

export const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
