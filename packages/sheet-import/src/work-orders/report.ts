/**
 * Laporan migrasi work order RK/ODP terbuka: ringkasan di konsol + file markdown di data/reports/.
 * Tabel berisi kode RK/ODP (data topologi) dan alamat sel; nama teknisi & koordinat tidak ditulis.
 */
import type { Issues } from "../issues";
import { changes, issuesSection } from "../report";
import { CLI_WORDING, type Wording } from "../wording";
import type { NodeWoAction, NodeWoApplyResult } from "./apply";
import type { NodeWoPlan } from "./extract";

const ACTION_LABEL: Record<NodeWoAction, string> = {
  created: "WO dibuat",
  exists: "WO sudah ada",
  built: "sudah dibangun (ada di topologi)",
  waiting_parent: "menunggu RK induk",
  failed: "tidak dibuat",
};

export function consoleSummary(plan: NodeWoPlan, issues: Issues, result: NodeWoApplyResult | null): string {
  const rk = plan.workOrders.filter((w) => w.type === "build_rk").length;
  const odp = plan.workOrders.filter((w) => w.type === "build_odp").length;
  const lines = [
    `Sumber: ${plan.filledRows} baris WO terisi di Shet Wo RK / Shet Wo ODP (selain baris placeholder), ${plan.skippedRows} dilewati`,
    `Rencana: ${plan.workOrders.length} WO (${rk} bangun RK, ${odp} bangun ODP)`,
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    const count = (a: NodeWoAction) => result.rows.filter((r) => r.action === a).length;
    lines.push(
      result.blocked
        ? "DIBATALKAN: ada error terhadap isi database (lihat laporan). Tidak ada yang disimpan:"
        : `${result.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  WO         : ${changes(result.workOrders)}`,
      `  Status     : ${result.statuses.assigned} ditugaskan, ${result.statuses.draft} draft`,
      `  Dilewati   : ${count("built")} sudah dibangun, ${count("exists")} WO sudah ada, ${count("waiting_parent")} menunggu RK induk, ${count("failed")} tidak lolos pemeriksaan`,
      `  Foto       : ${result.photos} link lokasi`,
      "  Dispatch   : tidak ada pesan WhatsApp yang dikirim (kirim dari menu Work Order)",
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: NodeWoPlan, issues: Issues, result: NodeWoApplyResult | null, meta: { generatedAt: Date; wording?: Wording }): string {
  const mode = !result
    ? "hanya pemeriksaan data (ada error di sheet)"
    : result.blocked
      ? "dibatalkan (ada error terhadap isi database, tidak ada yang disimpan)"
      : result.dryRun
        ? "dry-run (tidak ada yang disimpan)"
        : "apply (disimpan)";
  const out: string[] = ["# Laporan migrasi work order RK/ODP terbuka", ""];
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`, `- File sumber: ${plan.file} (tab Shet Wo RK, Shet Wo ODP)`, `- Mode: ${mode}`);
  out.push("", `> Laporan ini berisi data operasional. ${(meta.wording ?? CLI_WORDING).storageAdvice}`, "");
  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result), "```", "");
  if (!plan.workOrders.length && !plan.filledRows) {
    out.push("Tidak ada baris work order terbuka di sheet (hanya baris placeholder rumus).", "");
  }
  out.push(...issuesSection(issues));

  out.push("## Work order", "", "| Sel | Jenis | Kode rencana | Hasil | Kode WO | Status | Teknisi | Foto |", "|---|---|---|---|---|---|---|---|");
  const outcomes = new Map((result?.rows ?? []).map((r) => [r.at, r]));
  for (const w of plan.workOrders) {
    const o = outcomes.get(w.at);
    out.push(
      `| ${w.at} | ${w.type === "build_rk" ? "RK" : "ODP"} | ${w.plannedCode} | ${o ? ACTION_LABEL[o.action] : "-"} | ${o?.woCode ?? "-"} | ${o?.status ?? "-"} | ` +
        `${o ? `${o.assignees} dikenal${o.unknownTechnicians ? `, ${o.unknownTechnicians} tidak dikenal` : ""}` : `${w.technicianNames.length} nama`} | ${w.photoUrls.length} |`,
    );
  }
  out.push("");
  return out.join("\n");
}
