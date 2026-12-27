/**
 * Pembaca berkas .xlsx dari bytes untuk unggahan web. HANYA dipanggil di proses anak API (dan tes), karena membaca
 * berkas dari pengguna yang tidak dipercaya: ukuran dan bentuk dicek dulu (zip bomb, makro, XML tidak wajar,
 * alamat sel raksasa) sebelum read-excel-file ikut membaca. Setiap penolakan berupa SheetParseError dengan kode
 * yang dipetakan API ke pesan dan status HTTP.
 *
 * Pra-pindai memakai tata bahasa KETAT untuk tag <row> dan <c>: parser XML read-excel-file menormalkan nama dan nilai
 * atribut (tanda kutip tunggal, entitas &#49;, awalan namespace), sehingga pencarian teks longgar bisa dilewati.
 * Karena itu semua bentuk tag selain yang kanonik (`<row r="12" ...>`, atribut berkutip ganda tanpa `&`) ditolak,
 * bukan ditafsirkan. Export Excel dan Google Sheets selalu menulis bentuk kanonik.
 *
 * Jalur CLI (./node) tidak memakai modul ini: CLI membaca berkas milik sendiri dan tetap perilaku lama.
 */
import { SHEET_PARSE_LIMITS as LIMITS, type SheetImportErrorCode } from "@omvi/core";
import { unzipSync } from "fflate";
import readExcelFile from "read-excel-file/universal-single-thread";
import type { Cell, Row, Workbook } from "./workbook";

export type SheetParseCode = Extract<SheetImportErrorCode, "file_too_large" | "not_xlsx" | "bad_zip" | "zip_suspicious" | "sheet_limits" | "macro_not_allowed">;

export class SheetParseError extends Error {
  constructor(
    readonly code: SheetParseCode,
    /** Keterangan untuk log server (tanpa isi sel). */
    readonly detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "SheetParseError";
  }
}

export interface ParseOptions {
  /** Batas ukuran berkas (byte); bawaan 5 MiB. */
  maxFileBytes?: number;
}

export interface ParsedWorkbook {
  workbook: Workbook;
  /** Jumlah sel berisi (untuk anggaran sesi). */
  cells: number;
  sheetNames: string[];
}

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;

/** Nama entri zip yang aman: tanpa path keluar folder, garis miring balik, huruf kontrol, atau mutlak. */
function safeEntryName(name: string): boolean {
  if (!name || name.length > 260) return false;
  if (name.startsWith("/") || name.includes("\\") || name.includes(":")) return false;
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  return !name.split("/").some((part) => part === ".." || part === ".");
}

function isMacroEntry(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("vbaproject") || n.startsWith("xl/embeddings/") || n.startsWith("xl/activex/") || n.startsWith("xl/macrosheets/") || n.startsWith("xl/dialogsheets/");
}

// Tag <row> dan <c> kanonik. Sticky: dicocokkan tepat di posisi '<' tanpa memotong string.
const STRICT_TAG = /<(row|c)((?:[ \t\r\n]+[A-Za-z_][A-Za-z0-9_.:-]*="[^"<>&]*")*)[ \t\r\n]*\/?>/y;
const ATTR_R = /[ \t\r\n]r="([^"]*)"/g;
const CELL_REF = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/;
const ROW_REF = /^[1-9][0-9]{0,6}$/;
// Nama tag selengkapnya setelah '<' (sampai spasi, '>', '/', atau '<').
const TAG_NAME = /<([^\s<>/!?]+)/g;
// Bagian gambar: hanya di sini <xdr:row> yang berawalan namespace dibiarkan (satu tingkat folder, tanpa path lain)
const DRAWING_PART = /^xl\/drawings\/[^/]+\.xml$/i;

function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

interface PrescanState {
  fileCells: number;
  sharedStrings: number;
}

/** Pra-pindai satu bagian XML. `xml` sudah didekode UTF-8. */
function prescanXml(name: string, xml: string, state: PrescanState): void {
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) throw new SheetParseError("zip_suspicious", `${name}: DOCTYPE/ENTITY tidak diterima`);

  let rowTags = 0;
  let sheetCells = 0;
  TAG_NAME.lastIndex = 0;
  for (let m = TAG_NAME.exec(xml); m; m = TAG_NAME.exec(xml)) {
    const token = m[1]!;
    const local = token.slice(token.lastIndexOf(":") + 1);
    if (local === "si") {
      if (++state.sharedStrings > LIMITS.maxSharedStrings) throw new SheetParseError("sheet_limits", `${name}: terlalu banyak shared string`);
      continue;
    }
    if (local !== "row" && local !== "c") continue;
    // <xdr:row> di xl/drawings adalah posisi jangkar gambar (bukan baris lembar kerja) dan ada di export Excel yang berisi gambar
    if (token !== local && local === "row" && DRAWING_PART.test(name)) continue;

    STRICT_TAG.lastIndex = m.index;
    const tag = STRICT_TAG.exec(xml);
    if (!tag || tag.index !== m.index || token !== local) throw new SheetParseError("zip_suspicious", `${name}: bentuk tag <${local}> tidak kanonik`);
    if (tag[0].length > LIMITS.maxTagBytes) throw new SheetParseError("sheet_limits", `${name}: tag terlalu panjang`);

    const refs = [...tag[2]!.matchAll(ATTR_R)].map((a) => a[1]!);
    if (refs.length > 1) throw new SheetParseError("zip_suspicious", `${name}: atribut r ganda`);
    const ref = refs[0];

    if (local === "row") {
      if (++rowTags > LIMITS.maxRowTags) throw new SheetParseError("sheet_limits", `${name}: terlalu banyak tag row`);
      if (ref !== undefined && (!ROW_REF.test(ref) || Number(ref) > LIMITS.maxRows)) throw new SheetParseError("sheet_limits", `${name}: nomor baris di luar batas`);
    } else {
      if (++sheetCells > LIMITS.maxCellsPerSheet) throw new SheetParseError("sheet_limits", `${name}: terlalu banyak sel`);
      if (++state.fileCells > LIMITS.maxCellsPerFile) throw new SheetParseError("sheet_limits", "terlalu banyak sel di berkas");
      if (ref !== undefined) {
        const parts = CELL_REF.exec(ref);
        if (!parts) throw new SheetParseError("sheet_limits", `${name}: alamat sel tidak wajar`);
        if (colNumber(parts[1]!) > LIMITS.maxCols || Number(parts[2]) > LIMITS.maxRows) throw new SheetParseError("sheet_limits", `${name}: alamat sel di luar batas`);
      }
    }
  }
}

/** Pemeriksaan zip dan XML sebelum parser sebenarnya dijalankan. */
function inspect(bytes: Uint8Array): void {
  if (bytes.length === 0) throw new SheetParseError("not_xlsx", "berkas kosong");
  if (!ZIP_MAGIC.every((b, i) => bytes[i] === b)) throw new SheetParseError("not_xlsx", "bukan arsip zip");

  const names = new Set<string>();
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        if (names.size >= LIMITS.maxEntries) throw new SheetParseError("zip_suspicious", "terlalu banyak entri zip");
        if (!safeEntryName(f.name)) throw new SheetParseError("zip_suspicious", "nama entri zip tidak aman");
        if (names.has(f.name)) throw new SheetParseError("zip_suspicious", "nama entri zip ganda");
        names.add(f.name);
        if (isMacroEntry(f.name)) throw new SheetParseError("macro_not_allowed", "makro atau objek tertanam");
        if (f.originalSize > LIMITS.maxEntryBytes) throw new SheetParseError("zip_suspicious", "entri terlalu besar setelah dibuka");
        total += f.originalSize;
        if (total > LIMITS.maxTotalBytes) throw new SheetParseError("zip_suspicious", "isi terlalu besar setelah dibuka");
        if (f.originalSize > LIMITS.ratioFloorBytes && f.originalSize / Math.max(f.size, 1) > LIMITS.maxRatio) throw new SheetParseError("zip_suspicious", "rasio kompresi tidak wajar");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof SheetParseError) throw e;
    throw new SheetParseError("bad_zip", "arsip zip rusak");
  }

  if (!files["[Content_Types].xml"] || !files["xl/workbook.xml"]) throw new SheetParseError("not_xlsx", "bukan berkas .xlsx");

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const state: PrescanState = { fileCells: 0, sharedStrings: 0 };
  for (const [name, data] of Object.entries(files)) {
    const lower = name.toLowerCase();
    if (!lower.endsWith(".xml") && !lower.endsWith(".rels")) continue;
    // UTF-16 (BOM) atau byte NUL: bukan XML yang dipakai export spreadsheet
    if ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff) || data.subarray(0, 64).includes(0)) {
      throw new SheetParseError("zip_suspicious", `${name}: pengodean XML tidak didukung`);
    }
    const xml = decoder.decode(data);
    if (name === "[Content_Types].xml" && /macroEnabled/i.test(xml)) throw new SheetParseError("macro_not_allowed", "tipe konten bermakro");
    prescanXml(name, xml, state);
  }
}

/** Cek hasil parse: jumlah tab, baris, kolom, dan panjang teks sel. */
function validate(sheets: { sheet: string; data: unknown[][] }[]): { workbook: Map<string, Row[]>; cells: number } {
  if (sheets.length > LIMITS.maxSheets) throw new SheetParseError("sheet_limits", "terlalu banyak tab");
  const out = new Map<string, Row[]>();
  let cells = 0;
  for (const s of sheets) {
    const name = s.sheet.trim();
    if (name.length > LIMITS.maxTabNameChars) throw new SheetParseError("sheet_limits", "nama tab terlalu panjang");
    if (s.data.length > LIMITS.maxRows) throw new SheetParseError("sheet_limits", "terlalu banyak baris");
    const rows: Row[] = [];
    for (const raw of s.data) {
      if (raw.length > LIMITS.maxCols) throw new SheetParseError("sheet_limits", "terlalu banyak kolom");
      const row: Row = raw.map((v): Cell => {
        if (v === null || v === undefined) return null;
        if (typeof v === "string") {
          if (v.length > LIMITS.maxCellText) throw new SheetParseError("sheet_limits", "teks sel terlalu panjang");
          cells++;
          return v;
        }
        if (typeof v === "number" || typeof v === "boolean" || v instanceof Date) {
          cells++;
          return v;
        }
        cells++;
        return String(v);
      });
      rows.push(row);
    }
    out.set(name, rows);
  }
  return { workbook: out, cells };
}

/**
 * Baca satu berkas .xlsx dari bytes. Melempar SheetParseError untuk berkas yang ditolak; galat lain (mis. dari
 * read-excel-file) dibungkus menjadi bad_zip. Proses anak yang memanggil ini punya batas heap dan waktu sendiri.
 */
export async function parseWorkbookBytes(fileName: string, bytes: Uint8Array, options: ParseOptions = {}): Promise<ParsedWorkbook> {
  const max = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (bytes.length > max) throw new SheetParseError("file_too_large", "berkas melebihi batas ukuran");
  inspect(bytes);

  let sheets: { sheet: string; data: unknown[][] }[];
  try {
    sheets = (await readExcelFile(bytes)) as unknown as { sheet: string; data: unknown[][] }[];
  } catch (e) {
    if (e instanceof SheetParseError) throw e;
    throw new SheetParseError("bad_zip", "isi .xlsx tidak bisa dibaca");
  }
  const { workbook, cells } = validate(sheets);
  return { workbook: { file: fileName, sheets: workbook }, cells, sheetNames: [...workbook.keys()] };
}
