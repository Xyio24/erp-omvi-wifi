/**
 * Laporan migrasi stok: ringkasan di konsol + file markdown di data/reports/.
 * Kredensial superadmin ONT TIDAK PERNAH ditulis (hanya ada/tidak); nama pelanggan di form tidak ditulis.
 */
import type { Issues } from "../issues";
import { changes, escapeCell, issuesSection } from "../report";
import { CLI_WORDING, type Wording } from "../wording";
import type { StockApplyResult } from "./apply";
import type { StockPlan } from "./extract";

const STATUS_LABEL: Record<string, string> = { stock: "stok", installed: "terpasang", faulty: "rusak", returned: "kembali", lost: "hilang" };

export function consoleSummary(plan: StockPlan, issues: Issues, result: StockApplyResult | null, wording: Wording = CLI_WORDING): string {
  const byStatus = new Map<string, number>();
  for (const o of plan.onts) byStatus.set(o.status, (byStatus.get(o.status) ?? 0) + 1);
  const lines = [
    `Sumber: ${plan.models.length} model ONT (Bank), ${plan.items.length} barang (Stock Barang), ` +
      `${plan.counts.masterRows} baris MASTER DB ONT + ${plan.counts.inputRows} baris INPUT DATA ONT -> ${plan.onts.length} ONT unik per SN ` +
      `(${plan.counts.inputOnly} hanya di INPUT, ${plan.counts.duplicates} SN ganda)`,
    `ONT per status: ${[...byStatus].map(([s, n]) => `${STATUS_LABEL[s] ?? s} ${n}`).join(", ")}; ` +
      `${plan.onts.filter((o) => o.superadmin.user || o.superadmin.pass).length} punya kredensial superadmin`,
    `Barang keluar (form): ${plan.issue ? `${plan.issue.lines.length} baris barang, ${plan.issue.onts.length} ONT` : "-"}; ` +
      `RAB: ${plan.rab ? `${plan.rab.lines.length} baris` : "-"}`,
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    lines.push(
      result.blocked
        ? "DIBATALKAN: ada error (lihat laporan). Tidak ada yang disimpan:"
        : `${result.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  Model ONT   : ${changes(result.models)}; counter: ${result.counters.length ? result.counters.map((c) => `${c.model} ${c.from}->${c.to}`).join(", ") : "tidak berubah"}`,
      `  ONT         : ${changes(result.onts)}; ${result.merged.length} digabung dengan ONU dari migrasi pelanggan, ${result.temporaryAssetCodes} kode aset sementara`,
      `  Superadmin  : ${result.credentialsStored} ONT disimpan terenkripsi` +
        (result.credentialsSkipped ? `, ${result.credentialsSkipped} TIDAK disimpan (${wording.encryptionMissing})` : ""),
      `  Barang      : ${changes(result.items)}`,
      `  Saldo awal  : ${changes(result.openings)}`,
      `  Barang keluar: ${changes(result.issueMovements)}; pelanggan ${result.issueCustomerCode ? `tertaut (${result.issueCustomerCode})` : "tidak tertaut"}, teknisi ${result.issueStaffMatched ? "tertaut" : "tidak tertaut"}`,
      `  RAB         : ${result.purchaseRequest ? `${result.purchaseRequest.code} ${result.purchaseRequest.status} (${result.purchaseRequest.lines} baris)` : "-"}`,
      `  Saldo minus : ${result.negativeBalances.length ? result.negativeBalances.join(", ") : "tidak ada"}`,
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: StockPlan, issues: Issues, result: StockApplyResult | null, meta: { generatedAt: Date; encryption: boolean; wording?: Wording }): string {
  const wording = meta.wording ?? CLI_WORDING;
  const mode = !result
    ? "hanya pemeriksaan data (ada error di sheet)"
    : result.blocked
      ? "dibatalkan (ada error, tidak ada yang disimpan)"
      : result.dryRun
        ? "dry-run (tidak ada yang disimpan)"
        : "apply (disimpan)";
  const out: string[] = ["# Laporan migrasi stok", ""];
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`, `- File sumber: ${plan.file}`, `- Mode: ${mode}`);
  out.push(`- Kredensial superadmin ONT: ${wording.stockCredentialLine(meta.encryption)}; isinya tidak pernah ditulis ke laporan`);
  out.push("", `> Laporan ini berisi data inventaris. ${wording.storageAdvice}`, "");
  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result, wording), "```", "");
  out.push(...issuesSection(issues));

  out.push("## Model ONT", "", "| Model | Prefix | Last Number | Kategori |", "|---|---|---|---|");
  for (const m of plan.models) out.push(`| ${escapeCell(m.name)} | ${m.prefix} | ${m.lastNumber} | ${m.category ?? "-"} |`);

  out.push("", "## Barang & saldo awal", "", "| Barang | Merk | Kategori | Saldo awal | Satuan | Sumber |", "|---|---|---|---|---|---|");
  for (const i of plan.items) out.push(`| ${escapeCell(i.name)} | ${escapeCell(i.brand ?? "-")} | ${escapeCell(i.category)} | ${i.qty ?? "-"} | ${i.unit} | ${i.where} |`);

  out.push("", "## ONT", "", "| SN | Kode aset | Model | Status | Masuk | Keluar | Superadmin | Sumber |", "|---|---|---|---|---|---|---|---|");
  for (const o of plan.onts) {
    out.push(
      `| ${o.sn}${o.snValid ? "" : " (!)"} | ${o.assetCode ?? `MIG-${o.sn}*`} | ${escapeCell(o.modelText ?? "-")} | ${STATUS_LABEL[o.status]} | ` +
        `${o.receivedAt ?? "-"} | ${o.issuedAt ?? "-"} | ${o.superadmin.user || o.superadmin.pass ? "ada" : "-"} | ${o.where} |`,
    );
  }
  out.push("", "\\* kode aset sementara bila ONT belum ada di database. (!) SN tidak berbentuk GPON SN.", "");

  if (plan.issue) {
    out.push("## Form barang keluar", "", `Tanggal: ${plan.issue.date ?? "-"} (${plan.issue.dateWhere})`, "", "| Sel | Barang | Jumlah |", "|---|---|---|");
    for (const l of plan.issue.lines) out.push(`| ${l.where} | ${escapeCell(l.itemName)} | ${l.qty} |`);
    for (const o of plan.issue.onts) out.push(`| ${o.where} | ONT ${escapeCell(o.model ?? "-")} | ${o.assetCode ?? "-"} |`);
    out.push("");
  }
  if (plan.rab) {
    out.push("## RAB Pengadaan", "", "| Sel | Barang | Kategori | Jumlah | Satuan | Harga satuan | Total |", "|---|---|---|---|---|---|---|");
    for (const l of plan.rab.lines) {
      out.push(`| ${l.where} | ${escapeCell(l.name)} | ${escapeCell(l.category ?? "-")} | ${l.qty} | ${escapeCell(l.unit ?? "-")} | ${l.unitPrice} | ${l.total ?? "-"} |`);
    }
    out.push("", `Total di sheet: ${plan.rab.sheetTotal ?? "-"}${plan.rab.totalWhere ? ` (${plan.rab.totalWhere})` : ""}`, "");
  }
  return out.join("\n");
}
