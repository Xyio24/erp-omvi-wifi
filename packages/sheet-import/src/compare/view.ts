/** Tampilan terstruktur hasil perbandingan untuk menu Impor Data (rincian baris selisih hanya ada di laporan markdown). */
import type { CompareView } from "@omvi/core";
import { countDiffs, type ComparisonResult, type Section } from "./run";

export function compareViewOf(r: ComparisonResult): CompareView {
  const n = countDiffs(r);
  const section = (key: CompareView["sections"][number]["key"], label: string, s: Section<unknown>, diffs: number): CompareView["sections"][number] =>
    s.status === "ok"
      ? { key, label, status: "dibandingkan", skippedReason: null, diffs }
      : { key, label, status: "dilewati", skippedReason: s.reason, diffs: 0 };
  return {
    today: r.today,
    range: { from: r.range.from, to: r.range.to },
    sections: [
      section("customers", "Pelanggan (status dan jatuh tempo)", r.customers, n.customers),
      section("payments", "Pembayaran periode", r.payments, n.payments),
      section("cash", "Total kas per akun", r.cash, n.cash),
      section("stock_items", "Stok barang", r.stock, n.stockItems),
      section("onts", "Stok ONT (SN)", r.stock, n.onts),
    ],
    totalDiffs: n.total,
  };
}
