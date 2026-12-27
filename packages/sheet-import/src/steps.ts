/**
 * Memilih berkas sumber tiap langkah dari kumpulan berkas. Daftar tab dibaca dari katalog di @omvi/core, jadi
 * satu sumber kebenaran untuk "tab apa dipakai langkah apa". Urutan pemanggilan find* sama dengan CLI lama
 * (galat pertama yang muncul menentukan pesan).
 */
import { EXPORT_KIND_LABELS, SHEET_IMPORT_CATALOG, type ExportKind, type SheetImportStep } from "@omvi/core";
import { findOptionalWorkbook, findWorkbook, type Workbook } from "./workbook";

export type PickedBooks =
  | { step: "topology"; das: Workbook; dbAll: Workbook }
  | { step: "customers"; dbAll: Workbook; das: Workbook; stock: Workbook | null }
  | { step: "leads"; das: Workbook }
  | { step: "work-orders"; das: Workbook }
  | { step: "payments"; dbAll: Workbook }
  | { step: "cash"; book: Workbook }
  | { step: "stock"; book: Workbook }
  | { step: "compare"; books: Workbook[] };

/** Tab sumber pertama langkah ini untuk jenis export tertentu. */
function tabsOf(step: SheetImportStep, kind: ExportKind): readonly string[] {
  const source = SHEET_IMPORT_CATALOG[step].sources.find((s) => s.kind === kind);
  if (!source) throw new Error(`Katalog langkah ${step} tidak punya sumber ${kind}`);
  return source.tabs;
}

function need(step: SheetImportStep, books: readonly Workbook[], kind: ExportKind): Workbook {
  return findWorkbook([...books], [...tabsOf(step, kind)], EXPORT_KIND_LABELS[kind]);
}

/** Cari berkas sumber untuk langkah; melempar ImportInputError bila tidak ada atau ganda. */
export function pickBooks(step: SheetImportStep, books: readonly Workbook[]): PickedBooks {
  switch (step) {
    case "topology":
      return { step, das: need(step, books, "DAS"), dbAll: need(step, books, "DATABASE_ALL") };
    case "customers":
      return {
        step,
        dbAll: need(step, books, "DATABASE_ALL"),
        das: need(step, books, "DAS"),
        stock: findOptionalWorkbook([...books], [...tabsOf(step, "STOCK")], EXPORT_KIND_LABELS.STOCK),
      };
    case "leads":
    case "work-orders":
      return { step, das: need(step, books, "DAS") };
    case "payments":
      return { step, dbAll: need(step, books, "DATABASE_ALL") };
    case "cash":
      return { step, book: need(step, books, "LOG_UANG") };
    case "stock":
      return { step, book: need(step, books, "STOCK") };
    case "compare":
      return { step, books: [...books] };
  }
}

/** Nama berkas sumber yang dipakai (untuk laporan dan pengikatan simulasi). */
export function pickedFileNames(picked: PickedBooks): string[] {
  switch (picked.step) {
    case "topology":
      return [picked.das.file, picked.dbAll.file];
    case "customers":
      return [picked.dbAll.file, picked.das.file, ...(picked.stock ? [picked.stock.file] : [])];
    case "leads":
    case "work-orders":
      return [picked.das.file];
    case "payments":
      return [picked.dbAll.file];
    case "cash":
    case "stock":
      return [picked.book.file];
    case "compare":
      return picked.books.map((b) => b.file);
  }
}
