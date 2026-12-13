/** Laporan migrasi topologi: ringkasan di konsol + file markdown lengkap di data/reports/. */
import type { Issue, Issues } from "../issues";
import type { ApplyResult, EntityChanges } from "./apply";
import type { TopologyPlan } from "./extract";

const SEVERITY_LABEL: Record<Issue["severity"], string> = { error: "ERROR", warning: "PERINGATAN", info: "INFO" };

export function consoleSummary(plan: TopologyPlan, issues: Issues, result: ApplyResult | null): string {
  const lines = [
    `Sumber: ${plan.areas.length} area, ${plan.rks.length} RK, ${plan.odps.length} ODP, ` +
      `${plan.odps.reduce((n, o) => n + o.customerCodes.filter(Boolean).length, 0)} port terisi ID pelanggan`,
    `Referensi Plus Code: ${plan.reference.point.lat.toFixed(5)},${plan.reference.point.lng.toFixed(5)} (${plan.reference.source})`,
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    lines.push(
      `${result.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  OLT     : ${result.olt.name}${result.olt.created ? " (baru)" : ""}`,
      `  PON     : ${changes(result.ponPorts)}`,
      `  Area    : ${changes(result.areas)}`,
      `  RK      : ${changes(result.rks)}`,
      `  ODP     : ${changes(result.odps)}`,
      `  Pegawai : ${result.staffCreated.length} baru`,
      `  Foto    : ${result.photos} link, redaman instalasi: ${result.powerReadings} titik`,
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: TopologyPlan, issues: Issues, result: ApplyResult | null, meta: { files: string[]; generatedAt: Date }): string {
  const out: string[] = [];
  out.push("# Laporan migrasi topologi", "");
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`);
  out.push(`- File sumber: ${meta.files.join(", ")}`);
  out.push(`- Mode: ${result ? (result.dryRun ? "dry-run (tidak ada yang disimpan)" : "apply (disimpan)") : "hanya pemeriksaan data (ada error)"}`);
  out.push("", "> Laporan ini berisi data operasional. Simpan di folder `data/` saja, jangan di-commit.", "");

  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result), "```", "");

  out.push("## Masalah data", "");
  if (!issues.list.length) out.push("Tidak ada.", "");
  for (const severity of ["error", "warning", "info"] as const) {
    const list = issues.list.filter((i) => i.severity === severity);
    if (!list.length) continue;
    out.push(`### ${SEVERITY_LABEL[severity]} (${list.length})`, "", "| Lokasi | Kode | Keterangan |", "|---|---|---|");
    for (const i of list) out.push(`| ${i.at || "-"} | ${i.ref ?? "-"} | ${escape(i.message)} |`);
    out.push("");
  }

  out.push("## Area", "", "| Singkatan | Nama | Kode PON | Dibuka |", "|---|---|---|---|");
  for (const a of plan.areas) out.push(`| ${a.shortCode} | ${escape(a.name)} | ${a.ponCode} | ${a.openedAt ?? "-"} |`);

  out.push("", "## RK", "", "| Kode | Koordinat | Input (dBm) | Output port 1–8 (dBm) | Kabel (m) | Foto |", "|---|---|---|---|---|---|");
  for (const r of plan.rks) {
    out.push(`| ${r.code} | ${coord(r.location)} | ${num(r.inputPowerDbm)} | ${r.portPowerDbm.map(num).join(" / ")} | ${num(r.cableUsedM)} | ${r.photos.length} |`);
  }

  out.push("", "## ODP", "", "| Kode | Induk | Koordinat | Input (dBm) | Output port 1–8 (dBm) | Kabel | Port terisi | Foto |", "|---|---|---|---|---|---|---|---|");
  for (const o of plan.odps) {
    const cable = o.cableUsedM !== null ? `${o.cableUsedM} m` : (o.cableNote ?? "-");
    out.push(
      `| ${o.code} | ${o.parentCode ?? "-"} | ${coord(o.location)} | ${num(o.inputPowerDbm)} | ${o.portPowerDbm.map(num).join(" / ")} | ${escape(cable)} | ${o.customerCodes.filter(Boolean).length}/8 | ${o.photos.length} |`,
    );
  }
  out.push("");
  return out.join("\n");
}

function changes(c: EntityChanges): string {
  return `${c.created.length} baru, ${c.updated.length} diperbarui, ${c.skipped.length} sudah ada (dilewati)`;
}

function num(n: number | null): string {
  return n === null ? "-" : String(n);
}

function coord(p: { lat: number; lng: number } | null): string {
  return p ? `${p.lat.toFixed(6)},${p.lng.toFixed(6)}` : "-";
}

function escape(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
