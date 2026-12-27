/** Bagian laporan markdown yang dipakai bersama oleh semua perintah migrasi. */
import type { EntityChanges } from "./db-helpers";
import type { Issue, Issues } from "./issues";

const SEVERITY_LABEL: Record<Issue["severity"], string> = { error: "ERROR", warning: "PERINGATAN", info: "INFO" };

/** Daftar masalah data per tingkat (error, peringatan, info) dengan alamat selnya. */
export function issuesSection(issues: Issues): string[] {
  const out: string[] = ["## Masalah data", ""];
  if (!issues.list.length) out.push("Tidak ada.", "");
  for (const severity of ["error", "warning", "info"] as const) {
    const list = issues.list.filter((i) => i.severity === severity);
    if (!list.length) continue;
    out.push(`### ${SEVERITY_LABEL[severity]} (${list.length})`, "", "| Lokasi | Kode | Keterangan |", "|---|---|---|");
    for (const i of list) out.push(`| ${i.at || "-"} | ${i.ref ?? "-"} | ${escapeCell(i.message)} |`);
    out.push("");
  }
  return out;
}

export function changes(c: EntityChanges): string {
  return `${c.created.length} baru, ${c.updated.length} diperbarui, ${c.skipped.length} sudah ada (dilewati)`;
}

export function num(n: number | null): string {
  return n === null ? "-" : String(n);
}

export function coord(p: { lat: number; lng: number } | null): string {
  return p ? `${p.lat.toFixed(6)},${p.lng.toFixed(6)}` : "-";
}

/** Isi sel tabel markdown: tanpa "|" dan baris baru. */
export function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
