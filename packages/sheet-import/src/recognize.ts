/**
 * Pengenalan berkas dan kelengkapan sumber per langkah. Berkas dikenali dari NAMA TAB (bukan nama berkas):
 * satu berkas bisa dikenali sebagai lebih dari satu jenis export bila memuat tab dari jenis itu.
 */
import { EXPORT_KIND_LABELS, SHEET_IMPORT_CATALOG, SHEET_IMPORT_STEPS, type ExportKind, type SheetImportStep } from "@omvi/core";
import type { Workbook } from "./workbook";

/** Pasangan (jenis export, tab) yang dipakai langkah mana pun. */
function catalogTabs(): Map<string, Set<ExportKind>> {
  const map = new Map<string, Set<ExportKind>>();
  for (const step of SHEET_IMPORT_STEPS) {
    for (const source of SHEET_IMPORT_CATALOG[step].sources) {
      for (const tab of source.tabs) {
        const kinds = map.get(tab) ?? new Set<ExportKind>();
        kinds.add(source.kind);
        map.set(tab, kinds);
      }
    }
  }
  return map;
}

const CATALOG_TABS = catalogTabs();
const KIND_ORDER: readonly ExportKind[] = ["DAS", "DATABASE_ALL", "LOG_UANG", "STOCK"];

export interface WorkbookDescription {
  kinds: ExportKind[];
  /** Semua tab di berkas dengan jumlah baris (urutan di berkas). */
  tabs: { name: string; rows: number }[];
  /** Tab yang dipakai impor. */
  recognizedTabs: string[];
}

export function describeWorkbook(book: Workbook): WorkbookDescription {
  const kinds = new Set<ExportKind>();
  const recognizedTabs: string[] = [];
  for (const name of book.sheets.keys()) {
    const k = CATALOG_TABS.get(name);
    if (!k) continue;
    recognizedTabs.push(name);
    for (const kind of k) kinds.add(kind);
  }
  return {
    kinds: KIND_ORDER.filter((k) => kinds.has(k)),
    tabs: [...book.sheets].map(([name, rows]) => ({ name, rows: rows.length })),
    recognizedTabs,
  };
}

export interface SourceStatus {
  ok: boolean;
  missing: { kind: ExportKind; tab: string }[];
  /** Pesan berkas ganda (satu export dipenuhi lebih dari satu berkas), atau null. */
  ambiguous: string | null;
}

/** Cek sumber satu langkah terhadap kumpulan berkas. Sumber pelengkap (optional) tidak membuat langkah tidak siap. */
export function checkSources(step: SheetImportStep, books: readonly Workbook[]): SourceStatus {
  const def = SHEET_IMPORT_CATALOG[step];
  const missing: SourceStatus["missing"] = [];
  let ambiguous: string | null = null;
  let anyOptionalPresent = false;
  for (const source of def.sources) {
    const matches = books.filter((b) => source.tabs.every((t) => b.sheets.has(t)));
    if (matches.length > 1 && !ambiguous) {
      ambiguous = `Export "${EXPORT_KIND_LABELS[source.kind]}" ganda: ${matches.map((b) => b.file).join(", ")}. Sisakan satu file.`;
    }
    if (matches.length === 0) {
      if (source.optional) continue;
      // Berkas yang paling banyak memuat tab sumber ini menentukan tab mana yang kurang
      const best = books.map((b) => ({ b, n: source.tabs.filter((t) => b.sheets.has(t)).length })).sort((x, y) => y.n - x.n)[0];
      const have = best && best.n > 0 ? best.b : null;
      for (const tab of source.tabs) if (!have?.sheets.has(tab)) missing.push({ kind: source.kind, tab });
    } else if (source.optional) {
      anyOptionalPresent = true;
    }
  }
  // Bandingkan: tiap bagian berdiri sendiri, cukup satu sumber yang ada
  if (step === "compare") return { ok: anyOptionalPresent && !ambiguous, missing: [], ambiguous };
  return { ok: missing.length === 0 && !ambiguous, missing, ambiguous };
}
