/**
 * Pembaca berkas dari disk untuk CLI (scripts/migrate-sheets). Memakai read-excel-file/node langsung,
 * sama seperti CLI sebelum pustaka ini dipisah. API web TIDAK memakai modul ini: unggahan dibaca lewat ./parse.
 */
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import readExcelFile from "read-excel-file/node";
import type { Row, Workbook } from "./workbook";

export async function loadWorkbook(path: string): Promise<Workbook> {
  const sheets = await readExcelFile(path);
  return {
    file: basename(path),
    sheets: new Map(sheets.map((s) => [s.sheet.trim(), s.data as Row[]])),
  };
}

/** Muat semua .xlsx di folder (urut nama berkas). */
export async function loadWorkbooks(dir: string): Promise<Workbook[]> {
  const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".xlsx") && !f.startsWith("~$"));
  return Promise.all(files.sort().map((f) => loadWorkbook(join(dir, f))));
}
