/** Parameter URL halaman Keuangan (dipisah dari halaman supaya halaman bisa dimuat lazy). */
export const FINANCE_TABS = ["ringkasan", "kas", "transfer", "kategori", "fee", "kasbon", "online", "laporan"] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number];

export interface FinanceSearch {
  tab?: FinanceTab;
  /** Filter awal Buku Kas dari Ringkasan. */
  account?: string;
  review?: "1";
}

/** validateSearch untuk /finance. */
export function parseFinanceSearch(s: Record<string, unknown>): FinanceSearch {
  const tab = FINANCE_TABS.find((t) => t === s.tab);
  const out: FinanceSearch = {};
  if (tab && tab !== "ringkasan") out.tab = tab;
  if (typeof s.account === "string" && /^[0-9a-f-]{36}$/i.test(s.account)) out.account = s.account;
  if (s.review === "1" || s.review === 1) out.review = "1";
  return out;
}
