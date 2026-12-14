/**
 * Pembaca export xlsx spreadsheet lama. Workbook dikenali dari nama tab-nya,
 * bukan nama file, supaya nama file hasil download Google Sheets bebas.
 */
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import readExcelFile from "read-excel-file/node";

export type Cell = string | number | boolean | Date | null;
export type Row = Cell[];

export interface Workbook {
  /** Nama file (untuk laporan). */
  file: string;
  sheets: Map<string, Row[]>;
}

export async function loadWorkbook(path: string): Promise<Workbook> {
  const sheets = await readExcelFile(path);
  return {
    file: basename(path),
    sheets: new Map(sheets.map((s) => [s.sheet.trim(), s.data as Row[]])),
  };
}

/** Buat workbook di memori (dipakai tes dengan data sintetis). */
export function workbookFrom(file: string, sheets: Record<string, Row[]>): Workbook {
  return { file, sheets: new Map(Object.entries(sheets)) };
}

/** Muat semua .xlsx di folder. */
export async function loadWorkbooks(dir: string): Promise<Workbook[]> {
  const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".xlsx") && !f.startsWith("~$"));
  return Promise.all(files.sort().map((f) => loadWorkbook(join(dir, f))));
}

/** Cari workbook yang punya semua tab yang diminta. */
export function findWorkbook(books: Workbook[], requiredSheets: string[], label: string): Workbook {
  const found = findOptionalWorkbook(books, requiredSheets, label);
  if (!found) {
    throw new Error(`Export "${label}" tidak ditemukan: butuh file .xlsx yang punya tab ${requiredSheets.map((s) => `"${s}"`).join(", ")}.`);
  }
  return found;
}

/** Seperti findWorkbook, tetapi null bila tidak ada (untuk sumber pelengkap). */
export function findOptionalWorkbook(books: Workbook[], requiredSheets: string[], label: string): Workbook | null {
  const found = books.filter((b) => requiredSheets.every((s) => b.sheets.has(s)));
  if (found.length > 1) {
    throw new Error(`Export "${label}" ganda: ${found.map((b) => b.file).join(", ")}. Sisakan satu file.`);
  }
  return found[0] ?? null;
}

export function getSheet(book: Workbook, name: string): Row[] {
  const rows = book.sheets.get(name);
  if (!rows) throw new Error(`Tab "${name}" tidak ada di ${book.file}`);
  return rows;
}

/** "A" -> 0, "Z" -> 25, "AA" -> 26, "AL" -> 37. */
export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    const v = ch.charCodeAt(0) - 64;
    if (v < 1 || v > 26) throw new Error(`Kolom tidak valid: ${letters}`);
    n = n * 26 + v;
  }
  return n - 1;
}

/** 0 -> "A", 25 -> "Z", 26 -> "AA" (kebalikan colIndex). */
export function colLetters(index: number): string {
  if (!Number.isInteger(index) || index < 0) throw new Error(`Indeks kolom tidak valid: ${index}`);
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function cell(row: Row | undefined, letters: string): Cell {
  return row?.[colIndex(letters)] ?? null;
}

/** Semua nilai dari kolom-kolom tertentu (mis. untuk mencari titik referensi koordinat). */
export function columnValues(rows: Row[], cols: string[]): Cell[] {
  const idx = cols.map(colIndex);
  return rows.flatMap((row) => idx.map((i) => row[i] ?? null));
}

/** Teks sel untuk perbandingan header: huruf kecil, spasi dirapikan. */
export function headerText(value: Cell): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().toLowerCase() : "";
}

/** Kolom pertama di baris header yang teksnya mengandung `needle` (huruf kecil), atau null. */
export function findHeaderColumn(rows: Row[], rowNumber: number, needle: string): string | null {
  const row = rows[rowNumber - 1] ?? [];
  const i = row.findIndex((v) => headerText(v).includes(needle.toLowerCase()));
  return i < 0 ? null : colLetters(i);
}

/**
 * Pastikan struktur kolom masih sama dengan yang dipetakan.
 * Mencegah data masuk ke kolom yang salah bila sheet pernah disisipi kolom baru.
 */
export function assertHeaders(rows: Row[], rowNumber: number, expected: Record<string, string>, where: string): void {
  const row = rows[rowNumber - 1];
  const wrong = Object.entries(expected).filter(([col, label]) => !headerText(cell(row, col)).startsWith(label.toLowerCase()));
  if (wrong.length) {
    const detail = wrong.map(([col, label]) => `${col}${rowNumber} harusnya "${label}", isinya ${JSON.stringify(cell(row, col))}`).join("; ");
    throw new Error(`Struktur ${where} berubah: ${detail}. Sesuaikan pemetaan kolom di skrip migrasi.`);
  }
}
