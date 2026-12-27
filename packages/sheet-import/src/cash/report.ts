/**
 * Laporan migrasi buku kas: ringkasan di konsol + file markdown di data/reports/.
 * Wajib memuat total sheet vs total yang diimpor per akun, dan daftar baris yang perlu ditinjau
 * (alamat sel). Keterangan & nama orang sengaja tidak ditulis; buka sel sumbernya untuk detail.
 */
import { formatRupiah } from "@omvi/core";
import type { Issues } from "../issues";
import { changes, escapeCell, issuesSection } from "../report";
import { CLI_WORDING, type Wording } from "../wording";
import type { CashApplyResult, CashRowOutcome } from "./apply";
import { CATEGORY_NAMES } from "./categories";
import { totalsByAccount, type CashPlan, type TabTotals } from "./extract";
import { DATE_TOLERANCE_DAYS } from "./link";

const rp = (n: number | null) => (n === null ? "-" : formatRupiah(n));

/** Total yang diharapkan diimpor: total sheet (SUM angka) + nominal teks. Tanpa sel total, dipakai SUM baris. */
const tabExpected = (t: TabTotals) => (t.sheetTotal ?? t.sumIn - t.sumOut) + (t.textIn - t.textOut);
const tabImportOk = (t: TabTotals) => tabExpected(t) === t.importedIn - t.importedOut;

const MATCH_LABEL: Record<NonNullable<CashRowOutcome["customerMatch"]>, string> = {
  code: "ID di keterangan",
  exact: "nama persis",
  fuzzy: "nama mirip",
  weak: "nama lemah",
  ambiguous: "ambigu",
  none: "tidak ditemukan",
  payment: "dipastikan pembayaran",
};

export function consoleSummary(plan: CashPlan, issues: Issues, result: CashApplyResult | null): string {
  const byCategory = new Map<string, number>();
  for (const r of plan.rows) byCategory.set(CATEGORY_NAMES[r.category.key], (byCategory.get(CATEGORY_NAMES[r.category.key]) ?? 0) + 1);
  const lines = [
    `Sumber: ${plan.rows.length} baris (${plan.tabs.map((t) => `${t.tab} ${plan.rows.filter((r) => r.tab === t.tab).length}`).join(", ")})`,
    `Kategori: ${[...byCategory].map(([k, n]) => `${k} ${n}`).join(", ")}`,
    ...plan.tabs.map(
      (t) =>
        `Total tab ${t.tab}: sheet ${rp(t.sheetTotal)} (${t.totalCell}), baris angka (SUM) ${rp(t.sumIn - t.sumOut)} ` +
        `(masuk ${rp(t.sumIn)}, keluar ${rp(t.sumOut)})${t.sheetTotal === t.sumIn - t.sumOut ? " cocok" : " TIDAK COCOK"}; ` +
        `total sheet + teks = total impor: ${rp(t.sheetTotal ?? t.sumIn - t.sumOut)} + ${rp(t.textIn - t.textOut)} (${t.textCells.length} sel teks) ` +
        `= ${rp(tabExpected(t))}, impor ${rp(t.importedIn - t.importedOut)}${tabImportOk(t) ? " cocok" : " TIDAK COCOK"}`,
    ),
    ...(plan.grand ? [`Tab TOTAL UANG: total ${rp(plan.grand.net)}, masuk ${rp(plan.grand.totalIn)}, keluar ${rp(plan.grand.totalOut)}`] : []),
    `Masalah data: ${issues.count("error")} error, ${issues.count("warning")} peringatan, ${issues.count("info")} info`,
  ];
  if (result) {
    lines.push(
      result.blocked
        ? "DIBATALKAN: ada error (lihat laporan). Tidak ada yang disimpan:"
        : `${result.dryRun ? "Simulasi (dry-run, tidak disimpan)" : "Disimpan ke database"}:`,
      `  Transaksi  : ${changes(result.transactions)}`,
      `  Akun baru  : ${result.accountsCreated.length ? result.accountsCreated.join(", ") : "-"}; kategori baru: ${result.categoriesCreated.length ? result.categoriesCreated.join(", ") : "-"}`,
      `  Pembayaran : ${result.linkedPayments} baris ditautkan ke pembayaran LOG Payment ` +
        `(${result.rows.filter((r) => r.paymentOffset).length} dengan selisih tanggal ≤ ${DATE_TOLERANCE_DAYS} hari)`,
      `  Pelanggan  : ${result.rows.filter((r) => r.customerCode).length} baris tertaut ke pelanggan`,
      `  Tinjau     : ${result.needsReview} baris perlu ditinjau`,
      ...result.accounts.map(
        (a) =>
          `  ${a.account}: sheet masuk ${rp(a.sheetIn)} keluar ${rp(a.sheetOut)} | database masuk ${rp(a.dbIn)} keluar ${rp(a.dbOut)} ` +
          `-> ${a.ok ? "cocok" : "TIDAK COCOK"}`,
      ),
    );
  }
  return lines.join("\n");
}

export function markdownReport(plan: CashPlan, issues: Issues, result: CashApplyResult | null, meta: { generatedAt: Date; wording?: Wording }): string {
  const mode = !result
    ? "hanya pemeriksaan data (ada error di sheet)"
    : result.blocked
      ? "dibatalkan (ada error, tidak ada yang disimpan)"
      : result.dryRun
        ? "dry-run (tidak ada yang disimpan)"
        : "apply (disimpan)";
  const out: string[] = ["# Laporan migrasi buku kas", ""];
  out.push(`- Dibuat: ${meta.generatedAt.toISOString()}`, `- File sumber: ${plan.file} (tab CASH, TRANSFER, TOTAL UANG)`);
  out.push(`- Tanggal acuan (WIB): ${plan.today}`, `- Mode: ${mode}`);
  out.push("", `> Laporan ini berisi data keuangan. ${(meta.wording ?? CLI_WORDING).storageAdvice}`, "");
  out.push("## Ringkasan", "", "```", consoleSummary(plan, issues, result), "```", "");

  // ----- Total -----
  out.push("## Total sheet vs impor per akun", "");
  out.push("| Akun | Baris | Sheet masuk | Sheet keluar | Sheet saldo | Impor masuk | Impor keluar | Impor saldo | Status |", "|---|---|---|---|---|---|---|---|---|");
  const checks = new Map((result?.accounts ?? []).map((a) => [a.account, a]));
  for (const t of totalsByAccount(plan.rows)) {
    const c = checks.get(t.account.name);
    out.push(
      `| ${t.account.name} | ${t.rows} | ${rp(t.totalIn)} | ${rp(t.totalOut)} | ${rp(t.totalIn - t.totalOut)} | ` +
        `${c ? rp(c.dbIn) : "-"} | ${c ? rp(c.dbOut) : "-"} | ${c ? rp(c.dbIn - c.dbOut) : "-"} | ${c ? (c.ok ? "cocok" : "**TIDAK COCOK**") : "belum ditulis"} |`,
    );
  }
  out.push("", "| Tab | Sel total | Total di sheet | Masuk (SUM) | Keluar (SUM) | Masuk − keluar | Nominal teks (tidak di-SUM) | Status |", "|---|---|---|---|---|---|---|---|");
  for (const t of plan.tabs) {
    const computed = t.sumIn - t.sumOut;
    out.push(
      `| ${t.tab} | ${t.totalCell} | ${rp(t.sheetTotal)} | ${rp(t.sumIn)} | ${rp(t.sumOut)} | ${rp(computed)} | ${rp(t.textIn - t.textOut)} | ` +
        `${t.sheetTotal === null ? "tidak bisa dicek" : t.sheetTotal === computed ? "cocok" : "**TIDAK COCOK**"} |`,
    );
  }
  if (plan.grand) {
    const sumIn = plan.tabs.reduce((s, t) => s + t.sumIn, 0);
    const sumOut = plan.tabs.reduce((s, t) => s + t.sumOut, 0);
    out.push(
      `| TOTAL UANG | A2 / C2 / E2 | ${rp(plan.grand.net)} | ${rp(plan.grand.totalIn)} | ${rp(plan.grand.totalOut)} | ${rp(sumIn - sumOut)} | - | ` +
        `${plan.grand.net === sumIn - sumOut && plan.grand.totalIn === sumIn && plan.grand.totalOut === sumOut ? "cocok" : "**TIDAK COCOK**"} |`,
    );
  }

  // Nominal teks: SUM sheet mengabaikannya, tetapi tetap diimpor
  out.push("", "### Total sheet + nominal teks = total impor", "");
  out.push(
    "SUM di spreadsheet hanya menjumlah sel angka. Nominal yang diketik sebagai teks tetap diimpor, jadi total impor = total sheet + teks.",
    "",
    "| Tab | Total sheet (SUM angka) | + Nominal teks | = Diharapkan | Total impor | Status |",
    "|---|---|---|---|---|---|",
  );
  for (const t of plan.tabs) {
    out.push(
      `| ${t.tab} | ${rp(t.sheetTotal ?? t.sumIn - t.sumOut)} | ${rp(t.textIn - t.textOut)} (${t.textCells.length} sel) | ${rp(tabExpected(t))} | ` +
        `${rp(t.importedIn - t.importedOut)} | ${tabImportOk(t) ? "cocok" : "**TIDAK COCOK**"} |`,
    );
  }
  out.push("", "### Nominal teks (diimpor, tidak ikut SUM sheet)", "");
  const textCells = plan.tabs.flatMap((t) => t.textCells);
  if (!textCells.length) out.push("Tidak ada.");
  else {
    out.push("| Sel | Kolom sheet | Nilai terbaca | Dicatat sebagai |", "|---|---|---|---|");
    for (const c of textCells) {
      out.push(`| ${c.at} | ${c.side === "in" ? "uang masuk" : "uang keluar"} | ${rp(c.value)} | ${c.recordedAs === "in" ? "masuk" : "keluar"} |`);
    }
  }
  const unreadable = plan.tabs.flatMap((t) => t.unreadable);
  if (unreadable.length) out.push("", `Teks yang tidak terbaca sebagai nominal (tidak diimpor; SUM sheet juga mengabaikannya): ${unreadable.join(", ")}`);
  if (result) {
    out.push("", "Saldo akun di database (view cash_account_balances, termasuk saldo awal & transaksi lain):", "");
    for (const a of result.accounts) out.push(`- ${a.account}: ${rp(a.balance)}${a.otherRows ? ` (${a.otherRows} transaksi di luar sheet)` : ""}`);
  }
  out.push("");

  // ----- Perlu ditinjau -----
  out.push("## Baris perlu ditinjau", "");
  const outcomes = new Map((result?.rows ?? []).map((r) => [r.at, r]));
  const review = plan.rows.filter((r) => (outcomes.get(r.at)?.needsReview ?? r.reviewReasons.length > 0));
  if (!review.length) out.push("Tidak ada.", "");
  else {
    out.push("| Sel nominal | Sel tanggal | Akun | Arah | Tanggal | Nominal | Kategori | Alasan |", "|---|---|---|---|---|---|---|---|");
    for (const r of review) {
      const reasons = outcomes.get(r.at)?.reasons ?? r.reviewReasons;
      out.push(
        `| ${r.at} | ${r.dateAt} | ${r.account.name} | ${r.direction === "in" ? "masuk" : "keluar"} | ${r.txDate} | ${r.amount} | ` +
          `${CATEGORY_NAMES[r.category.key]} | ${escapeCell(reasons.join("; ") || "-")} |`,
      );
    }
    out.push("");
  }
  out.push(...issuesSection(issues));

  // ----- Semua baris -----
  out.push("## Semua baris", "");
  out.push("| Sel | Akun | Arah | Tanggal | Nominal | Kategori (aturan) | Pelanggan | Cara cocok | Pembayaran | Tinjau | Status |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of plan.rows) {
    const o = outcomes.get(r.at);
    out.push(
      `| ${r.at} | ${r.account.name} | ${r.direction === "in" ? "masuk" : "keluar"} | ${r.txDate} | ${r.amount} | ` +
        `${CATEGORY_NAMES[r.category.key]} (${r.category.rule}) | ${o?.customerCode ?? "-"} | ${o?.customerMatch ? MATCH_LABEL[o.customerMatch] : "-"} | ` +
        `${o?.paymentCode ? `${o.paymentCode}${o.paymentOffset ? ` (${o.paymentOffset > 0 ? "+" : ""}${o.paymentOffset} hari)` : ""}` : "-"} | ${(o?.needsReview ?? r.reviewReasons.length > 0) ? "ya" : "-"} | ${o?.status ?? "-"} |`,
    );
  }
  out.push("");
  return out.join("\n");
}
