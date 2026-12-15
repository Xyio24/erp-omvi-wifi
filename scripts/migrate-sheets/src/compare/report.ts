/**
 * Laporan perbandingan parallel run: ringkasan di konsol + file markdown di data/reports/.
 * Hanya ID pelanggan, nominal, tanggal, SN, dan nama barang; TIDAK ada nama, telepon, alamat, atau link foto.
 */
import { escapeCell, issuesSection } from "../report";
import type { PaymentLine } from "./compare";
import { countDiffs, type ComparisonResult, type Section } from "./run";

/** Batas baris per tabel selisih supaya laporan tetap terbaca; sisanya hanya dihitung. */
export const MAX_ROWS_PER_TABLE = 300;

const rp = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

function table(header: string[], rows: string[][], limit = MAX_ROWS_PER_TABLE): string[] {
  const out = [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`];
  for (const r of rows.slice(0, limit)) out.push(`| ${r.map((c) => escapeCell(c)).join(" | ")} |`);
  if (rows.length > limit) out.push("", `_${rows.length - limit} baris lagi tidak ditampilkan (batas ${limit} per tabel)._`);
  return out;
}

const KIND_CUSTOMER: Record<string, string> = {
  missing_in_erp: "Tidak ada di ERP",
  missing_in_sheet: "Tidak ada di sheet",
  status: "Status beda",
  due_date: "Jatuh tempo beda",
};

const payLabel = (p: PaymentLine | null) => (p ? `${p.paidOn} ${rp(p.amount)}${p.account ? ` (${p.account})` : ""}` : "-");

function skipped(title: string, s: Extract<Section<unknown>, { status: "skipped" }>): string[] {
  return [`## ${title}`, "", `Dilewati: ${s.reason}.`, ""];
}

export function markdownReport(r: ComparisonResult, meta: { generatedAt: Date }): string {
  const n = countDiffs(r);
  const lines: string[] = [
    "# Perbandingan parallel run: spreadsheet vs ERP",
    "",
    `Dibuat: ${meta.generatedAt.toISOString()}`,
    `Tanggal acuan status (WIB): ${r.today}`,
    `Periode pembayaran & kas: ${r.range.from} s.d. ${r.range.to}`,
    `Mode isolir ERP: ${r.erpSettings.isolationMode}; siklus tagihan: ${r.erpSettings.cycleDays} hari`,
    "",
    "Laporan ini hanya membaca: tidak ada data di ERP maupun di spreadsheet yang diubah. Selisih bukan selalu kesalahan; kolom \"Kemungkinan penyebab\" adalah dugaan, putuskan sumber yang benar sebelum memperbaikinya (lihat docs/parallel-run.md).",
    "",
    "## Ringkasan",
    "",
    ...table(
      ["Bagian", "Selisih", "Keterangan"],
      [
        ["Pelanggan (status & jatuh tempo)", String(n.customers), sectionNote(r.customers, (d) => `${d.matched} cocok ID dari ${d.sheetCount} di sheet / ${d.erpCount} di ERP`)],
        ["Pembayaran periode", String(n.payments), sectionNote(r.payments, (d) => `sheet ${d.sheet.count} (${rp(d.sheet.total)}), ERP ${d.erp.count} (${rp(d.erp.total)}), ${d.matched} cocok`)],
        ["Total kas per akun", String(n.cash), sectionNote(r.cash, (d) => `${d.accounts.length} akun dibandingkan`)],
        ["Stok barang", String(n.stockItems), sectionNote(r.stock, (d) => `${d.items.matched} barang cocok dari ${d.items.sheet} di sheet / ${d.items.erp} di ERP`)],
        ["Stok ONT (SN)", String(n.onts), sectionNote(r.stock, (d) => `${d.onts.matched} SN cocok dari ${d.onts.sheet} di sheet / ${d.onts.erp} di ERP`)],
      ],
    ),
    "",
    n.total === 0 ? "Tidak ada selisih pada bagian yang dibandingkan." : `Total ${n.total} selisih.`,
    "",
  ];

  // ----- Pelanggan -----
  if (r.customers.status === "skipped") lines.push(...skipped("Pelanggan", r.customers));
  else {
    const d = r.customers.data;
    lines.push("## Pelanggan: status dan jatuh tempo", "", `Sumber: ${r.customers.files.join(", ")}`, "");
    lines.push(...table(["Status", "Di sheet", "Di ERP"], Object.entries(d.byStatus).map(([k, v]) => [k, String(v.sheet), String(v.erp)])), "");
    if (!d.diffs.length) lines.push("Tidak ada selisih.", "");
    else lines.push(...table(["ID", "Jenis", "Sheet", "ERP", "Kemungkinan penyebab"], d.diffs.map((x) => [x.code, KIND_CUSTOMER[x.kind] ?? x.kind, x.sheet, x.erp, x.cause])), "");
  }

  // ----- Pembayaran -----
  if (r.payments.status === "skipped") lines.push(...skipped("Pembayaran", r.payments));
  else {
    const d = r.payments.data;
    lines.push(
      `## Pembayaran ${d.from} s.d. ${d.to}`,
      "",
      `Sumber: ${r.payments.files.join(", ")} (tab LOG Payment)`,
      "",
      `Sheet: ${d.sheet.count} pembayaran, ${rp(d.sheet.total)}. ERP: ${d.erp.count} pembayaran, ${rp(d.erp.total)}. Cocok: ${d.matched}.`,
      `Selisih total nominal (ERP - sheet): ${rp(d.erp.total - d.sheet.total)}.`,
      "",
    );
    const kind = { sheet_only: "Hanya di sheet", erp_only: "Hanya di ERP", amount: "Nominal beda" } as const;
    if (!d.diffs.length) lines.push("Tidak ada selisih.", "");
    else lines.push(...table(["ID", "Jenis", "Sheet", "ERP", "Kemungkinan penyebab"], d.diffs.map((x) => [x.customerCode, kind[x.kind], payLabel(x.sheet), `${payLabel(x.erp)}${x.erp ? ` [${x.erp.ref}]` : ""}`, x.cause])), "");
  }

  // ----- Kas -----
  if (r.cash.status === "skipped") lines.push(...skipped("Total kas per akun", r.cash));
  else {
    const d = r.cash.data;
    lines.push(`## Total kas per akun ${d.from} s.d. ${d.to}`, "", `Sumber: ${r.cash.files.join(", ")} (tab CASH & TRANSFER)`, "");
    const fmt = (t: { totalIn: number; totalOut: number } | null) => (t ? `masuk ${rp(t.totalIn)}, keluar ${rp(t.totalOut)}, bersih ${rp(t.totalIn - t.totalOut)}` : "tidak ada");
    lines.push(...table(["Akun", "Sheet", "ERP", "Sama?"], d.accounts.map((a) => [a.account, fmt(a.sheet), fmt(a.erp), a.same ? "ya" : "TIDAK"])), "");
    if (d.diffs.length) {
      lines.push("### Selisih kas", "", ...table(["Akun", "Kemungkinan penyebab"], d.diffs.map((x) => [x.account, x.cause])), "");
    }
    if (d.erpOpening.some((a) => a.openingBalance !== 0)) {
      lines.push("Saldo awal akun di ERP (tidak ikut dibandingkan; hanya mutasi periode):", "", ...table(["Akun", "Saldo awal"], d.erpOpening.filter((a) => a.openingBalance !== 0).map((a) => [a.name, rp(a.openingBalance)])), "");
    }
  }

  // ----- Stok -----
  if (r.stock.status === "skipped") lines.push(...skipped("Stok", r.stock));
  else {
    const d = r.stock.data;
    lines.push("## Stok barang", "", `Sumber: ${r.stock.files.join(", ")}`, "");
    const kind = { qty: "Jumlah beda", missing_in_erp: "Tidak ada di ERP", missing_in_sheet: "Tidak ada di sheet" } as const;
    if (!d.items.diffs.length) lines.push("Barang: tidak ada selisih.", "");
    else lines.push(...table(["Barang", "Merek", "Jenis", "Sheet", "ERP", "Kemungkinan penyebab"], d.items.diffs.map((x) => [x.name, x.brand ?? "-", kind[x.kind], x.sheetQty === null ? "-" : String(x.sheetQty), x.erpQty === null ? "-" : String(x.erpQty), x.cause])), "");
    lines.push("## Stok ONT (menurut SN)", "");
    lines.push(...table(["Status", "Di sheet", "Di ERP"], Object.entries(d.onts.byStatus).map(([k, v]) => [k, String(v.sheet), String(v.erp)])), "");
    const okind = { status: "Status beda", missing_in_erp: "Tidak ada di ERP", missing_in_sheet: "Tidak ada di sheet" } as const;
    if (!d.onts.diffs.length) lines.push("ONT: tidak ada selisih.", "");
    else lines.push(...table(["SN", "Jenis", "Sheet", "ERP", "Kemungkinan penyebab"], d.onts.diffs.map((x) => [x.sn, okind[x.kind], x.sheet, x.erp, x.cause])), "");
  }

  // ----- Masalah pembacaan sheet -----
  for (const [title, s] of [
    ["pelanggan", r.customers],
    ["pembayaran", r.payments],
    ["kas", r.cash],
    ["stok", r.stock],
  ] as const) {
    if (s.status === "ok" && s.issues.list.length) lines.push(`## Catatan pembacaan sheet: ${title}`, "", ...issuesSection(s.issues).slice(2));
  }
  return `${lines.join("\n")}\n`;
}

function sectionNote<T>(s: Section<T>, f: (d: T) => string): string {
  return s.status === "ok" ? f(s.data) : `dilewati: ${s.reason}`;
}

export function consoleSummary(r: ComparisonResult): string {
  const n = countDiffs(r);
  const part = (label: string, s: Section<unknown>, count: number) => `${label}: ${s.status === "ok" ? `${count} selisih` : "dilewati"}`;
  return [
    `Perbandingan per ${r.today} (WIB), periode ${r.range.from} s.d. ${r.range.to}`,
    part("Pelanggan", r.customers, n.customers),
    part("Pembayaran", r.payments, n.payments),
    part("Kas per akun", r.cash, n.cash),
    part("Stok barang", r.stock, n.stockItems),
    part("Stok ONT", r.stock, n.onts),
    n.total === 0 ? "Tidak ada selisih." : `Total ${n.total} selisih; lihat laporan untuk dugaan penyebab.`,
  ].join("\n");
}
