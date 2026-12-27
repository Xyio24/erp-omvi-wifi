/**
 * Laporan migrasi lead: ringkasan di konsol + file markdown di data/reports/.
 * Tabel per lead sengaja tanpa nama, telepon, alamat & koordinat; buka sel sumbernya (kolom "Sel") untuk detail.
 */
import { LEAD_STATUS_LABELS } from "@omvi/core";
import type { Issues } from "../issues";
import { changes, issuesSection } from "../report";
import { CLI_WORDING, type Wording } from "../wording";
import type { LeadApplyResult } from "./apply";
import type { LeadPlan } from "./extract";

export function consoleSummary(plan: LeadPlan, issues: Issues, result: LeadApplyResult | null): string {
  const lines = [
    `Sumber: ${plan.answerRows} jawaban form di F. Pem Baru, ${plan.skippedRows} dilewati`,
    `Rencana: ${plan.leads.length} lead (${plan.leads.filter((l) => l.status === "scheduled").length} dijadwalkan, ` +
      `${plan.leads.filter((l) => l.status === "new").length} baru sebelum pencocokan pelanggan), ${plan.leads.reduce((n, l) => n + l.photos.length, 0)} link foto`,
    `Status request pemasangan dihitung per tanggal ${plan.today} (WIB)`,
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    lines.push(
      result.blocked
        ? "DIBATALKAN: ada error terhadap isi database (lihat laporan). Tidak ada yang disimpan:"
        : `${result.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  Lead   : ${changes(result.leads)}`,
      `  Status : ${(["new", "scheduled", "converted", "rejected", "cancelled"] as const).map((s) => `${LEAD_STATUS_LABELS[s]} ${result.statuses[s]}`).join(", ")}`,
      `  Tertaut: ${result.rows.filter((r) => r.customerCode).length} lead ke pelanggan hasil migrasi (telepon ${result.rows.filter((r) => r.matchedBy === "phone").length}, nama ${result.rows.filter((r) => r.matchedBy === "name").length})`,
      `  Foto   : ${result.photos} lampiran baru (rumah & KTP)`,
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: LeadPlan, issues: Issues, result: LeadApplyResult | null, meta: { generatedAt: Date; wording?: Wording }): string {
  const mode = !result
    ? "hanya pemeriksaan data (ada error di sheet)"
    : result.blocked
      ? "dibatalkan (ada error terhadap isi database, tidak ada yang disimpan)"
      : result.dryRun
        ? "dry-run (tidak ada yang disimpan)"
        : "apply (disimpan)";
  const out: string[] = ["# Laporan migrasi lead", ""];
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`, `- File sumber: ${plan.file} (tab F. Pem Baru)`);
  out.push(`- Tanggal acuan (WIB): ${plan.today}`, `- Mode: ${mode}`);
  out.push("", `> Laporan ini berisi data calon pelanggan (tanpa nama/telepon). ${(meta.wording ?? CLI_WORDING).storageAdvice}`, "");
  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result), "```", "");
  out.push(...issuesSection(issues));

  out.push("## Lead", "", "| Sel | Status | Pelanggan tertaut | Cocok lewat | Paket | Closing | Koordinat | Foto | Hasil |", "|---|---|---|---|---|---|---|---|---|");
  const outcomes = new Map((result?.rows ?? []).map((r) => [r.at, r]));
  for (const l of plan.leads) {
    const o = outcomes.get(l.at);
    out.push(
      `| ${l.at} | ${LEAD_STATUS_LABELS[o?.status ?? l.status]} | ${o?.customerCode ?? "-"} | ${o?.matchedBy ? (o.matchedBy === "phone" ? "telepon" : "nama") : "-"} | ` +
        `${o ? (o.packageMatched ? "cocok" : l.packageText ? "teks saja" : "-") : "-"} | ${o ? (o.closingMatched ? "pegawai" : l.closingByLabel ? "label saja" : "-") : "-"} | ` +
        `${l.location ? "ya" : "tidak"} | ${l.photos.length} | ${o?.action ?? "-"} |`,
    );
  }
  out.push("");
  return out.join("\n");
}
