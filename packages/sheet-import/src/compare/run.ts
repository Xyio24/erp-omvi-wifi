/**
 * Orkestrasi perintah "compare": baca export spreadsheet terbaru (memakai extractor migrasi yang sama), baca ERP
 * read-only, bandingkan per bagian. Tiap bagian berdiri sendiri: export yang tidak ada atau gagal dibaca hanya
 * menandai bagiannya "dilewati", bagian lain tetap dibandingkan. TIDAK menulis apa pun (lihat erp.ts: transaksi
 * read-only).
 */
import { addDays, DEFAULT_CYCLE_DAYS, type LocalDate } from "@omvi/core";
import type { DbOrTx } from "@omvi/db";
import { totalsByAccount, extractCash } from "../cash/extract";
import { cellOf, extractCustomers } from "../customers/extract";
import { Issues } from "../issues";
import { extractPayments } from "../payments/extract";
import { extractStock } from "../stock/extract";
import { findOptionalWorkbook, type Workbook } from "../workbook";
import {
  compareCash,
  compareCustomers,
  comparePayments,
  compareStock,
  normalizeKey,
  type CashCompareResult,
  type CashTotals,
  type CustomerCompareResult,
  type PaymentCompareResult,
  type PaymentLine,
  type SheetCustomer,
  type StatusClass,
  type StockCompareResult,
} from "./compare";
import { loadErpCash, loadErpCashAccounts, loadErpCustomerCodes, loadErpCustomers, loadErpPayments, loadErpStock, readErpSettings, type ErpSettings } from "./erp";

export type Section<T> = { status: "ok"; data: T; issues: Issues; files: string[] } | { status: "skipped"; reason: string };

export interface ComparisonResult {
  today: LocalDate;
  range: { from: LocalDate; to: LocalDate };
  erpSettings: ErpSettings;
  customers: Section<CustomerCompareResult>;
  payments: Section<PaymentCompareResult & { sheetRowsTotal: number }>;
  cash: Section<CashCompareResult & { erpOpening: { name: string; openingBalance: number }[] }>;
  stock: Section<StockCompareResult>;
}

export interface ComparisonOptions {
  today: LocalDate;
  range: { from: LocalDate; to: LocalDate };
  books: Workbook[];
  /** Titik referensi Plus Code pendek (dipakai pembaca pelanggan). */
  reference?: { lat: number; lng: number } | null;
  /** Teks galat bagian yang gagal dibaca; bawaan e.message (CLI). API memberi fungsi yang tidak memuat data/SQL. */
  formatError?: (e: unknown) => string;
  /** Tempat export dicari, untuk kalimat "tidak ditemukan"; bawaan "di folder" (CLI). */
  missingWhere?: string;
}

const MISSING = (label: string, sheets: string[], where: string) =>
  `Export ${label} tidak ditemukan ${where} (butuh tab ${sheets.map((s) => `"${s}"`).join(", ")}); bagian ini dilewati`;

function failed(label: string, e: unknown, format: (e: unknown) => string): { status: "skipped"; reason: string } {
  return { status: "skipped", reason: `${label} gagal dibaca: ${format(e)}` };
}

const defaultFormat = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const SHEET_STATUS: Record<"active" | "isolated" | "pending_install", StatusClass> = { active: "aktif", isolated: "isolir", pending_install: "menunggu_pasang" };

export async function compareAll(tx: DbOrTx, opts: ComparisonOptions): Promise<ComparisonResult> {
  const { books, today, range } = opts;
  const format = opts.formatError ?? defaultFormat;
  const where = opts.missingWhere ?? "di folder";
  const erpSettings = await readErpSettings(tx);
  const cycleDays = erpSettings.cycleDays || DEFAULT_CYCLE_DAYS;
  const dbAll = findOptionalWorkbook(books, ["LOG Payment", "DB Pelanggan Active"], "DATABASE ALL");
  const das = findOptionalWorkbook(books, ["WO.Pasng Baru"], "DAS INPUT PELANGGAN");
  const stockBook = findOptionalWorkbook(books, ["MASTER DB ONT", "Bank", "Stock Barang"], "STOCK BARANG");
  const cashBook = findOptionalWorkbook(books, ["CASH", "TRANSFER"], "LOG UANG WIFI");
  const optionalStock = findOptionalWorkbook(books, ["MASTER DB ONT"], "STOCK BARANG");

  // ----- Pelanggan -----
  let customers: ComparisonResult["customers"];
  if (!dbAll || !das) customers = { status: "skipped", reason: MISSING("DATABASE ALL + DAS INPUT PELANGGAN", ["DB Pelanggan Active", "WO.Pasng Baru"], where) };
  else {
    try {
      const issues = new Issues();
      const plan = extractCustomers({ dbAll, das, stock: optionalStock }, issues, { today, reference: opts.reference ?? null, cycleDays });
      const sheet: SheetCustomer[] = plan.customers.map((c) => ({
        code: c.code,
        cls: c.isFasum ? "fasum" : SHEET_STATUS[c.status],
        nextDueDate: c.nextDueDate,
        where: cellOf(c, "expired"),
      }));
      const erp = await loadErpCustomers(tx);
      customers = { status: "ok", data: compareCustomers(sheet, erp, { today, cycleDays, isolationMode: erpSettings.isolationMode }), issues, files: [dbAll.file, das.file] };
    } catch (e) {
      customers = failed("Data pelanggan", e, format);
    }
  }

  // ----- Pembayaran -----
  let paymentsSection: ComparisonResult["payments"];
  if (!dbAll) paymentsSection = { status: "skipped", reason: MISSING("DATABASE ALL", ["LOG Payment", "DB Pelanggan Active"], where) };
  else {
    try {
      const issues = new Issues();
      const plan = extractPayments(dbAll, issues, { today, cycleDays });
      const sheet: PaymentLine[] = plan.payments.map((p) => ({
        customerCode: p.customerCode,
        paidOn: p.paidOn,
        amount: p.amount,
        account: p.account?.name ?? null,
        ref: `LOG Payment baris ${p.row}`,
      }));
      // Toleransi tanggal dua arah: ambil ERP sedikit di luar periode supaya pasangan di tepi periode tidak terlepas
      const wide = { from: addDays(range.from, -3), to: addDays(range.to, 3) };
      const erp = await loadErpPayments(tx, wide);
      const known = await loadErpCustomerCodes(tx);
      const data = comparePayments(sheet, erp, range, known);
      paymentsSection = { status: "ok", data: { ...data, sheetRowsTotal: plan.counts.rows }, issues, files: [dbAll.file] };
    } catch (e) {
      paymentsSection = failed("LOG Payment", e, format);
    }
  }

  // ----- Kas -----
  let cash: ComparisonResult["cash"];
  if (!cashBook) cash = { status: "skipped", reason: MISSING("LOG UANG WIFI", ["CASH", "TRANSFER"], where) };
  else {
    try {
      const issues = new Issues();
      const plan = extractCash(cashBook, issues, { today });
      const inRange = plan.rows.filter((r) => r.txDate >= range.from && r.txDate <= range.to);
      const sheet: CashTotals[] = totalsByAccount(inRange).map((t) => ({ account: t.account.name, totalIn: t.totalIn, totalOut: t.totalOut }));
      const erp = await loadErpCash(tx, range);
      const data = compareCash(sheet, erp, range);
      cash = { status: "ok", data: { ...data, erpOpening: await loadErpCashAccounts(tx) }, issues, files: [cashBook.file] };
    } catch (e) {
      cash = failed("LOG UANG", e, format);
    }
  }

  // ----- Stok -----
  let stock: ComparisonResult["stock"];
  if (!stockBook) stock = { status: "skipped", reason: MISSING("STOCK BARANG", ["MASTER DB ONT", "Bank", "Stock Barang"], where) };
  else {
    try {
      const issues = new Issues();
      const plan = extractStock(stockBook, issues);
      const erp = await loadErpStock(tx);
      // Form "Log Barang Keluar" yang terisi dicatat sebagai stok keluar saat migrasi (kolom Jumlah belum dikurangi):
      // samakan di sini supaya tidak muncul sebagai selisih tetap. Hanya barang bernama unik (seperti apply).
      const nameKey = (n: string) => n.trim().replace(/\s+/g, " ").toLowerCase();
      const issued = new Map<string, number>();
      for (const line of plan.issue?.lines ?? []) issued.set(nameKey(line.itemName), (issued.get(nameKey(line.itemName)) ?? 0) + line.qty);
      const nameCount = new Map<string, number>();
      for (const i of plan.items) nameCount.set(nameKey(i.name), (nameCount.get(nameKey(i.name)) ?? 0) + 1);
      const adjusted = (i: (typeof plan.items)[number]) => (i.qty === null || nameCount.get(nameKey(i.name)) !== 1 ? i.qty : i.qty - (issued.get(nameKey(i.name)) ?? 0));
      const data = compareStock(
        plan.items.map((i) => ({ key: normalizeKey(i.name, i.brand), name: i.name, brand: i.brand, qty: adjusted(i) })),
        erp.items,
        plan.onts.map((o) => ({ sn: o.sn, status: o.status })),
        erp.onts,
      );
      stock = { status: "ok", data, issues, files: [stockBook.file] };
    } catch (e) {
      stock = failed("Data stok", e, format);
    }
  }

  return { today, range, erpSettings, customers, payments: paymentsSection, cash, stock };
}

/** Jumlah selisih per bagian (untuk ringkasan & kode keluar). */
export function countDiffs(r: ComparisonResult): { customers: number; payments: number; cash: number; stockItems: number; onts: number; total: number } {
  const customers = r.customers.status === "ok" ? r.customers.data.diffs.length : 0;
  const payments = r.payments.status === "ok" ? r.payments.data.diffs.length : 0;
  const cash = r.cash.status === "ok" ? r.cash.data.diffs.length : 0;
  const stockItems = r.stock.status === "ok" ? r.stock.data.items.diffs.length : 0;
  const onts = r.stock.status === "ok" ? r.stock.data.onts.diffs.length : 0;
  return { customers, payments, cash, stockItems, onts, total: customers + payments + cash + stockItems + onts };
}
