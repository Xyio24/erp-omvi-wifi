/**
 * Laporan migrasi pelanggan: ringkasan di konsol + file markdown lengkap di data/reports/.
 * Tabel per layanan sengaja tanpa nama, telepon & alamat; cocokkan lewat ID pelanggan.
 */
import type { Issues } from "../issues";
import { changes, escapeCell, issuesSection } from "../report";
import { CLI_WORDING, type Wording } from "../wording";
import type { CustomerApplyResult } from "./apply";
import type { CustomerPlan, PlannedCustomer } from "./extract";

const STATUS_LABEL: Record<PlannedCustomer["status"], string> = { active: "aktif", isolated: "isolir", pending_install: "menunggu pemasangan" };

export interface CustomerReportMeta {
  files: string[];
  generatedAt: Date;
  /** true bila password PPPoE bersama tersedia (CLI: LEGACY_PPPOE_PASSWORD diisi). */
  pppoePassword: boolean;
  wording?: Wording;
}

function planStatus(plan: CustomerPlan) {
  const n = (f: (c: PlannedCustomer) => boolean) => plan.customers.filter(f).length;
  return {
    active: n((c) => c.status === "active" && !c.isFasum),
    isolated: n((c) => c.status === "isolated"),
    fasum: n((c) => c.isFasum),
    pending: n((c) => c.status === "pending_install"),
  };
}

export function consoleSummary(plan: CustomerPlan, issues: Issues, result: CustomerApplyResult | null): string {
  const s = planStatus(plan);
  const lines = [
    `Sumber: ${plan.counts.activeRows} pelanggan di DB Pelanggan Active, ${plan.counts.workOrders} WO pasang baru, ` +
      `${plan.counts.odpPortIds} ID di port DB ODP, ${plan.counts.payments} baris LOG Payment, ${plan.counts.stockOnts} ONT di stok`,
    `Rencana: ${plan.customers.length} pelanggan (${s.active} aktif, ${s.isolated} isolir, ${s.fasum} FASUM, ${s.pending} menunggu pemasangan), ` +
      `${plan.customers.filter((c) => c.onu).length} ONU, ${plan.customers.reduce((n, c) => n + c.attachments.length, 0)} link foto`,
    `Status dihitung per tanggal ${plan.today} (WIB)`,
    `Referensi Plus Code: ${plan.reference.point.lat.toFixed(5)},${plan.reference.point.lng.toFixed(5)} (${plan.reference.source})`,
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    const r = result;
    lines.push(
      r.blocked
        ? "DIBATALKAN: ada error terhadap isi database (lihat laporan). Tidak ada yang disimpan:"
        : `${r.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  Pelanggan : ${changes(r.customers)}`,
      `  Layanan   : ${changes(r.subscriptions)}`,
      `  Status    : ${r.statuses.active} aktif, ${r.statuses.isolated} isolir, ${r.statuses.fasum} FASUM, ${r.statuses.pending_install} menunggu pemasangan`,
      `  ONU       : ${r.onus.created.length} baru (${r.temporaryAssetCodes} kode aset sementara MIG-<SN>), ` +
        `${r.onus.updated.length} dari stok dipasangkan, ${r.onus.skipped.length} sudah terpasang`,
      `  PPPoE     : username = ID pelanggan; password ${r.pppoePasswords ? `diisi untuk ${r.pppoePasswords} layanan (terenkripsi)` : "tidak diisi"}`,
      `  Foto      : ${r.photos} link, redaman sheet ONU (sumber migrasi, bukan baseline): ${r.powerReadings} titik` +
        (r.relabeledReadings ? `, ${r.relabeledReadings} baris lama dilabeli ulang dari install ke migration` : ""),
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: CustomerPlan, issues: Issues, result: CustomerApplyResult | null, meta: CustomerReportMeta): string {
  const out: string[] = [];
  const mode = !result
    ? "hanya pemeriksaan data (ada error di sheet)"
    : result.blocked
      ? "dibatalkan (ada error terhadap isi database, tidak ada yang disimpan)"
      : result.dryRun
        ? "dry-run (tidak ada yang disimpan)"
        : "apply (disimpan)";
  out.push("# Laporan migrasi pelanggan", "");
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`);
  out.push(`- File sumber: ${meta.files.join(", ")}`);
  out.push(`- Tanggal acuan status (WIB): ${plan.today}`);
  out.push(`- Mode: ${mode}`);
  const wording = meta.wording ?? CLI_WORDING;
  out.push(`- Password PPPoE lama: ${wording.pppoeReportLine(meta.pppoePassword)}`);
  out.push("", `> Laporan ini berisi data operasional pelanggan. ${wording.storageAdvice}`, "");

  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result), "```", "");
  out.push(...issuesSection(issues));

  out.push(
    "## Layanan",
    "",
    "| ID | Sumber | Paket | Status | FASUM | Jatuh tempo | Isolir sejak | PSB | ODP / port | PON / ONU | SN ONU | Kode aset | Foto |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const c of plan.customers) {
    const asset = c.onu ? (c.onu.assetCode ?? `MIG-${c.onu.sn}*`) : "-";
    out.push(
      `| ${c.code} | ${c.source.sheet} baris ${c.source.row} | ${escapeCell(c.packageName)} | ${STATUS_LABEL[c.status]} | ${c.isFasum ? "ya" : "-"} | ` +
        `${c.nextDueDate ?? "-"} | ${c.isolatedSince ?? "-"} | ${c.psbDate ?? "-"} | ${c.odpCode} / ${c.odpPort} | ${c.ponCode} / ${c.onuIndex ?? "-"} | ` +
        `${c.onu?.sn ?? "-"} | ${asset} | ${c.attachments.length} |`,
    );
  }
  out.push("", "\\* kode aset sementara bila ONU belum ada di database (SN tidak tercatat di MASTER DB ONT).", "");
  return out.join("\n");
}
