/** Laporan migrasi pembayaran: ringkasan di konsol + file markdown di data/reports/ (tanpa nama pelanggan). */
import { formatRupiah } from "@omvi/core";
import type { Issues } from "../issues";
import { changes, issuesSection } from "../report";
import { CLI_WORDING, type Wording } from "../wording";
import type { PaymentApplyResult } from "./apply";
import type { PaymentPlan } from "./extract";

export function consoleSummary(plan: PaymentPlan, issues: Issues, result: PaymentApplyResult | null): string {
  const lines = [
    `Sumber: ${plan.counts.rows} baris LOG Payment (${plan.counts.skipped} dilewati)`,
    `Rencana: ${plan.payments.length} pembayaran, total ${formatRupiah(plan.totals.amount)} ` +
      `(tunai ${formatRupiah(plan.totals.cash)}, transfer ${formatRupiah(plan.totals.transfer)})`,
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    lines.push(
      result.blocked
        ? "DIBATALKAN: ada error terhadap isi database (lihat laporan). Tidak ada yang disimpan:"
        : `${result.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  Pembayaran : ${changes(result.payments)}`,
      `  Total      : ${formatRupiah(result.writtenTotal)} di database untuk baris sheet ini`,
      `  Dilewati   : ${result.missingCustomers.length} pembayaran tanpa pelanggan di database`,
      `  Akun kas   : ${result.accountsCreated.length ? `${result.accountsCreated.join(", ")} (baru)` : "tidak ada yang baru"}`,
      `  Kasir      : ${result.cashierMatched} pembayaran tertaut ke pegawai (sisanya hanya label)`,
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: PaymentPlan, issues: Issues, result: PaymentApplyResult | null, meta: { generatedAt: Date; wording?: Wording }): string {
  const mode = !result
    ? "hanya pemeriksaan data (ada error di sheet)"
    : result.blocked
      ? "dibatalkan (ada error terhadap isi database, tidak ada yang disimpan)"
      : result.dryRun
        ? "dry-run (tidak ada yang disimpan)"
        : "apply (disimpan)";
  const out: string[] = ["# Laporan migrasi pembayaran", ""];
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`, `- File sumber: ${plan.file} (tab LOG Payment)`, `- Mode: ${mode}`);
  out.push("", `> Laporan ini berisi data keuangan pelanggan. ${(meta.wording ?? CLI_WORDING).storageAdvice}`, "");
  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result), "```", "");
  out.push(...issuesSection(issues));

  const missing = new Set(result?.missingCustomers ?? []);
  out.push("## Pembayaran", "", "| Kode | ID | Baris | Tanggal bayar | Nominal | Metode | Akun | Periode | Kasir | Catatan |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const p of plan.payments) {
    out.push(
      `| ${p.code} | ${p.customerCode} | ${p.row} | ${p.paidOn} | ${p.amount} | ${p.method === "cash" ? "tunai" : "transfer"} | ${p.account?.name ?? "-"} | ` +
        `${p.periodStart} s/d ${p.periodEnd} | ${p.cashierLabel ?? "-"} | ${[p.firstPayment ? "PSB" : "", missing.has(p.code) ? "pelanggan tidak ada" : ""].filter(Boolean).join(", ") || "-"} |`,
    );
  }
  out.push("");
  return out.join("\n");
}
