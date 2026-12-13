/** Catatan masalah data selama migrasi, dikumpulkan untuk laporan dry-run. */

export type Severity = "error" | "warning" | "info";

export interface Issue {
  severity: Severity;
  /** Lokasi di sheet, mis. "DB ODP!S13". */
  at: string;
  /** Entitas terkait, mis. kode ODP. */
  ref?: string;
  message: string;
}

export class Issues {
  readonly list: Issue[] = [];

  add(severity: Severity, at: string, message: string, ref?: string): void {
    this.list.push(ref === undefined ? { severity, at, message } : { severity, at, message, ref });
  }
  error(at: string, message: string, ref?: string): void {
    this.add("error", at, message, ref);
  }
  warn(at: string, message: string, ref?: string): void {
    this.add("warning", at, message, ref);
  }
  info(at: string, message: string, ref?: string): void {
    this.add("info", at, message, ref);
  }

  count(severity: Severity): number {
    return this.list.filter((i) => i.severity === severity).length;
  }
  get hasErrors(): boolean {
    return this.count("error") > 0;
  }
}

/** Alamat sel gaya spreadsheet: at("DB ODP", "S", 13) -> "DB ODP!S13". */
export function at(sheet: string, col: string, row: number): string {
  return `${sheet}!${col}${row}`;
}
