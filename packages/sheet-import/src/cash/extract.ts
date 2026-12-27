/**
 * Ekstraksi buku kas dari export LOG UANG WIFI:
 *   "CASH"       → akun Kas Tunai. Kiri (A–D) uang masuk, kanan (F–I) uang keluar. C2 = total (masuk − keluar).
 *   "TRANSFER"   → akun bank/e-wallet. Kiri (A–F) masuk dengan Asal (pengirim) & Tujuan (akun),
 *                  kanan (H–M) keluar dengan Asal (akun) & Tujuan (penerima). C2 = total.
 *   "TOTAL UANG" → A2 total, C2 total masuk, E2 total keluar (gabungan kedua tab).
 *
 * Setiap baris dinilai: tanggal (teks Indonesia, serial, Date; tanggal janggal -> perlu ditinjau),
 * nominal ("Rp", pemisah ribuan), kategori (aturan kata kunci), dan nama di keterangan (dicocokkan
 * ke pelanggan/pegawai oleh apply).
 *
 * Verifikasi total (dua lapis; selisih = error dan tidak ada yang disimpan):
 *   1. Total sheet dihitung persis seperti SUM di spreadsheet: HANYA sel bernilai angka. Hasilnya harus sama
 *      dengan sel total (C2) dan tab TOTAL UANG.
 *   2. Nominal yang diketik sebagai TEKS tetap diimpor, tetapi SUM sheet mengabaikannya. Nilainya dicatat per
 *      sel (TabTotals.textCells), lalu dicek: total sheet + teks = total yang akan diimpor. Selisih karena
 *      sebab lain (mis. baris hilang) = error.
 *
 * Fungsi ini murni (tanpa database).
 */
import type { LocalDate } from "@omvi/core";
import { parseAmount } from "../amounts";
import { at, type Issues } from "../issues";
import { nameFromDescription, type DescriptionName } from "../name-match";
import { parseSheetDate, suspiciousDateReason } from "../sheet-dates";
import { isBlank, text } from "../values";
import { assertHeaders, cell, headerText, type Row, type Workbook } from "../workbook";
import { accountFromLabel, CASH_ACCOUNT, type AccountRef } from "./accounts";
import { categorizeCash, type CategoryResult, type Direction } from "./categories";

export const SHEET_CASH = "CASH";
export const SHEET_TRANSFER = "TRANSFER";
export const SHEET_TOTAL = "TOTAL UANG";
const HEADER_ROW = 5;
const FIRST_ROW = 6;

export type CashTab = typeof SHEET_CASH | typeof SHEET_TRANSFER;

interface SideLayout {
  direction: Direction;
  amount: string;
  date: string;
  description: string;
  /** Kolom akun kas milik sendiri (TRANSFER: Tujuan untuk masuk, Asal untuk keluar). */
  account?: string;
  /** Kolom pihak lawan (TRANSFER: Asal untuk masuk, Tujuan untuk keluar). */
  counterparty?: string;
}

interface TabLayout {
  tab: CashTab;
  headers: Record<string, string>;
  sides: SideLayout[];
}

const LAYOUTS: TabLayout[] = [
  {
    tab: SHEET_CASH,
    headers: { B: "Nominal", C: "Tanggal", D: "Keterangan", G: "Nominal", H: "Tanggal", I: "Keperluan" },
    sides: [
      { direction: "in", amount: "B", date: "C", description: "D" },
      { direction: "out", amount: "G", date: "H", description: "I" },
    ],
  },
  {
    tab: SHEET_TRANSFER,
    headers: { B: "Nominal", C: "Tanggal", D: "Keterangan", E: "Asal", F: "Tujuan", I: "Nominal", J: "Tanggal", K: "Keperluan", L: "Asal", M: "Tujuan" },
    sides: [
      { direction: "in", amount: "B", date: "C", description: "D", counterparty: "E", account: "F" },
      { direction: "out", amount: "I", date: "J", description: "K", account: "L", counterparty: "M" },
    ],
  },
];

export interface PlannedCashRow {
  tab: CashTab;
  row: number;
  /** Alamat sel nominal, mis. "CASH!B6" (kunci baris di laporan). */
  at: string;
  /** Alamat sel tanggal. */
  dateAt: string;
  direction: Direction;
  account: AccountRef;
  amount: number;
  txDate: LocalDate;
  description: string;
  category: CategoryResult;
  counterparty: string | null;
  /** Nama orang & ID pelanggan yang terbaca di keterangan. */
  person: DescriptionName;
  /** Nominal berupa teks (SUM sheet tidak menjumlahkannya). */
  amountFromText: boolean;
  /** Pasangan transfer antar akun (alamat sel baris pasangannya). */
  transferPair: string | null;
  /** Alasan perlu ditinjau dari pemeriksaan sheet (pencocokan pelanggan ditambahkan oleh apply). */
  reviewReasons: string[];
}

/** Nominal berupa teks di sheet: diimpor, tetapi tidak ikut SUM spreadsheet. */
export interface TextAmountCell {
  /** Alamat sel nominal, mis. "CASH!B10". */
  at: string;
  /** Sisi sheet tempat sel berada (kolom uang masuk / keluar). */
  side: Direction;
  /** Nilai terbaca (bertanda; negatif = pengurang di kolomnya). */
  value: number;
  /** Arah transaksi yang dicatat setelah nominal negatif dibalik. */
  recordedAs: Direction;
}

export interface TabTotals {
  tab: CashTab;
  /** Sel total di sheet (C2) dan isinya. */
  totalCell: string;
  sheetTotal: number | null;
  /** Jumlah nominal angka per sisi, persis seperti SUM di sheet. */
  sumIn: number;
  sumOut: number;
  /** Nominal teks yang ikut diimpor tetapi tidak dijumlah sheet (bertanda, per sisi). */
  textIn: number;
  textOut: number;
  /** Sel nominal teks beserta nilai terbacanya. */
  textCells: TextAmountCell[];
  /** Sel teks yang tidak terbaca sebagai nominal (tidak diimpor; SUM sheet juga mengabaikannya). */
  unreadable: string[];
  /** Total baris yang akan diimpor dari tab ini (nominal mutlak per arah yang dicatat). */
  importedIn: number;
  importedOut: number;
}

export interface AccountTotals {
  account: AccountRef;
  rows: number;
  totalIn: number;
  totalOut: number;
}

export interface CashPlan {
  rows: PlannedCashRow[];
  tabs: TabTotals[];
  /** Total gabungan di tab TOTAL UANG (null bila tab tidak ada). */
  grand: { net: number | null; totalIn: number | null; totalOut: number | null } | null;
  file: string;
  today: LocalDate;
}

export function extractCash(book: Workbook, issues: Issues, options: { today: LocalDate }): CashPlan {
  const rows: PlannedCashRow[] = [];
  const tabs: TabTotals[] = [];
  for (const layout of LAYOUTS) {
    const sheet = book.sheets.get(layout.tab);
    if (!sheet) {
      issues.error("", `Tab "${layout.tab}" tidak ada di ${book.file}`);
      continue;
    }
    assertHeaders(sheet, HEADER_ROW, layout.headers, layout.tab);
    const totals: TabTotals = {
      tab: layout.tab,
      totalCell: at(layout.tab, "C", 2),
      sheetTotal: null,
      sumIn: 0,
      sumOut: 0,
      textIn: 0,
      textOut: 0,
      textCells: [],
      unreadable: [],
      importedIn: 0,
      importedOut: 0,
    };
    const label = headerText(cell(sheet[1], "B"));
    const total = parseAmount(cell(sheet[1], "C"));
    if (!label.startsWith("total") || total.value === null || total.fromText) {
      issues.warn(totals.totalCell, `Sel total tab ${layout.tab} tidak ditemukan (B2 "TOTAL UANG =", C2 angka); total sheet tidak bisa dicek`);
    } else {
      totals.sheetTotal = total.value;
    }
    const defaultAccount = layout.tab === SHEET_CASH ? CASH_ACCOUNT : mainAccount(sheet, layout, issues);
    for (const side of layout.sides) {
      rows.push(...readSide(sheet, layout.tab, side, defaultAccount, totals, issues, options.today));
    }
    for (const r of rows) {
      if (r.tab !== layout.tab) continue;
      if (r.direction === "in") totals.importedIn += r.amount;
      else totals.importedOut += r.amount;
    }
    tabs.push(totals);
  }
  pairTransfers(rows);
  checkTabTotals(tabs, issues);
  const grand = readGrandTotal(book, tabs, issues);
  checkImportedTotals(tabs, grand, issues);
  return { rows, tabs, grand, file: book.file, today: options.today };
}

/** Akun utama tab TRANSFER: akun yang paling sering muncul di kolom Tujuan uang masuk. */
function mainAccount(rows: Row[], layout: TabLayout, issues: Issues): AccountRef | null {
  const side = layout.sides.find((s) => s.direction === "in" && s.account);
  if (!side?.account) return null;
  const counts = new Map<string, { ref: AccountRef; n: number }>();
  for (let i = FIRST_ROW - 1; i < rows.length; i++) {
    const ref = accountFromLabel(text(cell(rows[i], side.account)));
    if (!ref) continue;
    const c = counts.get(ref.name) ?? { ref, n: 0 };
    c.n++;
    counts.set(ref.name, c);
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (!best) issues.warn(at(layout.tab, side.account, HEADER_ROW), `Tidak ada akun tujuan yang dikenali di tab ${layout.tab}`);
  return best?.ref ?? null;
}

interface RawRow {
  r: number;
  date: LocalDate | null;
}

function readSide(
  rows: Row[],
  tab: CashTab,
  side: SideLayout,
  defaultAccount: AccountRef | null,
  totals: TabTotals,
  issues: Issues,
  today: LocalDate,
): PlannedCashRow[] {
  const where = (col: string, r: number) => at(tab, col, r);
  // Tanggal dibaca lebih dulu supaya tiap baris bisa dibandingkan dengan baris sebelum & sesudahnya
  const raw: RawRow[] = [];
  for (let i = FIRST_ROW - 1; i < rows.length; i++) {
    const row = rows[i];
    if ([side.amount, side.date, side.description].every((c) => isBlank(cell(row, c)))) continue;
    raw.push({ r: i + 1, date: parseSheetDate(cell(row, side.date)) });
  }

  const out: PlannedCashRow[] = [];
  raw.forEach((item, idx) => {
    const row = rows[item.r - 1];
    const r = item.r;
    const amountAt = where(side.amount, r);
    const reasons: string[] = [];
    const amount = parseAmount(cell(row, side.amount));
    const description = text(cell(row, side.description));

    if (amount.value === null) {
      if (amount.invalid) {
        if (amount.fromText) totals.unreadable.push(amountAt);
        issues.warn(amountAt, `Nominal "${text(cell(row, side.amount))}" tidak terbaca; baris tidak diimpor (SUM sheet juga mengabaikannya)`);
      } else {
        issues.warn(amountAt, "Nominal kosong; baris tidak diimpor");
      }
      return;
    }
    if (amount.value === 0) {
      issues.info(amountAt, "Nominal 0; baris tidak diimpor");
      return;
    }
    if (amount.fromText) {
      issues.warn(amountAt, `Nominal berupa teks (${amount.value}); diimpor, tetapi tidak ikut dijumlah total sheet`);
      reasons.push("nominal berupa teks di sheet");
    } else {
      if (side.direction === "in") totals.sumIn += amount.value;
      else totals.sumOut += amount.value;
    }
    if (amount.fromText) {
      if (side.direction === "in") totals.textIn += amount.value;
      else totals.textOut += amount.value;
    }
    if (amount.rounded) issues.info(amountAt, `Nominal dibulatkan menjadi ${amount.value}`);

    let direction = side.direction;
    let value = amount.value;
    if (value < 0) {
      direction = direction === "in" ? "out" : "in";
      value = -value;
      issues.warn(amountAt, `Nominal negatif di kolom uang ${side.direction === "in" ? "masuk" : "keluar"}; dicatat sebagai uang ${direction === "in" ? "masuk" : "keluar"}`);
      reasons.push("nominal negatif");
    }
    if (amount.fromText) totals.textCells.push({ at: amountAt, side: side.direction, value: amount.value, recordedAs: direction });

    // ----- Tanggal -----
    const dateAt = where(side.date, r);
    // Tetangga pembanding hanya tanggal yang wajar: tanggal janggal (mis. tahun 2028) tidak boleh
    // membuat baris normal di sekitarnya ikut dianggap melompat
    const plausible = (x: RawRow) => x.date !== null && suspiciousDateReason(x.date, today) === null;
    const prev = raw.slice(0, idx).reverse().find(plausible)?.date ?? null;
    const next = raw.slice(idx + 1).find(plausible)?.date ?? null;
    let txDate = item.date;
    if (!txDate) {
      const fallback = prev ?? next;
      const rawText = text(cell(row, side.date));
      if (!fallback) {
        issues.error(dateAt, rawText ? `Tanggal "${rawText}" tidak terbaca` : "Tanggal kosong");
        return;
      }
      issues.warn(dateAt, `${rawText ? `Tanggal "${rawText}" tidak terbaca` : "Tanggal kosong"}; dipakai tanggal baris terdekat ${fallback}`);
      reasons.push(`tanggal tidak terbaca, sementara ${fallback}`);
      txDate = fallback;
    } else {
      const suspicious = suspiciousDateReason(txDate, today, { prev, next });
      if (suspicious) {
        issues.warn(dateAt, `Tanggal mencurigakan: ${suspicious}`);
        reasons.push(suspicious);
      }
    }

    // ----- Akun & pihak lawan -----
    let account = defaultAccount;
    if (side.account) {
      const label = text(cell(row, side.account));
      const ref = accountFromLabel(label);
      if (ref) account = ref;
      else if (label) {
        issues.warn(where(side.account, r), `Akun "${label}" tidak dikenali; dipakai ${defaultAccount?.name ?? "-"}`);
        reasons.push(`akun "${label}" tidak dikenali`);
      }
    }
    if (!account) {
      issues.error(amountAt, `Akun kas baris ini tidak bisa ditentukan`);
      return;
    }
    const counterparty = side.counterparty ? text(cell(row, side.counterparty)) : null;

    // ----- Kategori -----
    const desc = description ?? "";
    if (!description) {
      issues.warn(where(side.description, r), "Keterangan kosong");
      reasons.push("keterangan kosong");
    }
    const category = categorizeCash(desc, direction);
    if (!category.matched) reasons.push("kategori tidak dikenali");

    out.push({
      tab,
      row: r,
      at: amountAt,
      dateAt,
      direction,
      account,
      amount: value,
      txDate,
      description: description ?? "(tanpa keterangan)",
      category,
      counterparty,
      person: nameFromDescription(desc),
      amountFromText: amount.fromText,
      transferPair: null,
      reviewReasons: reasons,
    });
  });
  return out;
}

/** Transfer antar akun: baris keluar di akun A dan masuk di akun B, tanggal & nominal sama. */
function pairTransfers(rows: PlannedCashRow[]): void {
  const transfers = rows.filter((r) => r.category.key === "transfer");
  for (const out of transfers.filter((r) => r.direction === "out")) {
    const match = transfers.find(
      (r) => r.direction === "in" && !r.transferPair && r.account.name !== out.account.name && r.txDate === out.txDate && r.amount === out.amount,
    );
    if (match) {
      out.transferPair = match.at;
      match.transferPair = out.at;
    }
  }
  for (const r of transfers) if (!r.transferPair) r.reviewReasons.push("transfer antar akun tanpa pasangan di tab lain");
}

function checkTabTotals(tabs: TabTotals[], issues: Issues): void {
  for (const t of tabs) {
    if (t.sheetTotal === null) continue;
    const computed = t.sumIn - t.sumOut;
    if (computed !== t.sheetTotal) {
      issues.error(
        t.totalCell,
        `Total tab ${t.tab} di sheet ${t.sheetTotal}, hasil penjumlahan baris ${computed} (masuk ${t.sumIn} − keluar ${t.sumOut}); ada baris di luar rentang rumus atau rumus berubah`,
      );
    }
  }
}

/**
 * Rekonsiliasi dengan nominal teks: total sheet (SUM angka) + teks = total yang akan diimpor.
 * Selisih di luar nominal teks berarti ada baris yang hilang atau berubah saat dibaca: error.
 */
export function checkImportedTotals(tabs: readonly TabTotals[], grand: CashPlan["grand"], issues: Issues): void {
  for (const t of tabs) {
    const sheetNet = t.sumIn - t.sumOut;
    // Selisih terhadap total sheet sudah dilaporkan checkTabTotals; jangan menggandakan error yang sama
    if (t.sheetTotal !== null && t.sheetTotal !== sheetNet) continue;
    const textNet = t.textIn - t.textOut;
    const expected = (t.sheetTotal ?? sheetNet) + textNet;
    const imported = t.importedIn - t.importedOut;
    if (imported !== expected) {
      issues.error(
        t.totalCell,
        `Total impor tab ${t.tab} ${imported} tidak sama dengan total sheet ${t.sheetTotal ?? sheetNet} + nominal teks ${textNet} = ${expected}; ` +
          `ada baris yang hilang atau berubah saat dibaca`,
      );
    }
  }
  // Gabungan: hanya bila TOTAL UANG sendiri cocok dengan SUM baris (selisihnya sudah dilaporkan readGrandTotal)
  if (!grand || grand.net === null) return;
  const sheetNet = tabs.reduce((s, t) => s + t.sumIn - t.sumOut, 0);
  if (grand.net !== sheetNet) return;
  const textNet = tabs.reduce((s, t) => s + t.textIn - t.textOut, 0);
  const imported = tabs.reduce((s, t) => s + t.importedIn - t.importedOut, 0);
  if (imported !== grand.net + textNet) {
    issues.error(
      at(SHEET_TOTAL, "A", 2),
      `Total impor gabungan ${imported} tidak sama dengan total sheet ${grand.net} + nominal teks ${textNet} = ${grand.net + textNet}`,
    );
  }
}

function readGrandTotal(book: Workbook, tabs: TabTotals[], issues: Issues): CashPlan["grand"] {
  const rows = book.sheets.get(SHEET_TOTAL);
  if (!rows) {
    issues.warn("", `Tab "${SHEET_TOTAL}" tidak ada; total gabungan tidak dicek`);
    return null;
  }
  const value = (col: string) => {
    const a = parseAmount(cell(rows[1], col));
    return a.fromText ? null : a.value;
  };
  const grand = { net: value("A"), totalIn: value("C"), totalOut: value("E") };
  const sumIn = tabs.reduce((s, t) => s + t.sumIn, 0);
  const sumOut = tabs.reduce((s, t) => s + t.sumOut, 0);
  const check = (cellAddr: string, sheet: number | null, computed: number, label: string) => {
    if (sheet === null) issues.warn(at(SHEET_TOTAL, cellAddr, 2), `${label} di tab ${SHEET_TOTAL} kosong atau bukan angka`);
    else if (sheet !== computed) issues.error(at(SHEET_TOTAL, cellAddr, 2), `${label} di sheet ${sheet}, hasil penjumlahan baris ${computed}`);
  };
  check("A", grand.net, sumIn - sumOut, "Total uang");
  check("C", grand.totalIn, sumIn, "Total uang masuk");
  check("E", grand.totalOut, sumOut, "Total uang keluar");
  return grand;
}

/** Total per akun dari baris rencana (masuk/keluar), urut nama akun. */
export function totalsByAccount(rows: readonly PlannedCashRow[]): AccountTotals[] {
  const map = new Map<string, AccountTotals>();
  for (const r of rows) {
    const t = map.get(r.account.name) ?? { account: r.account, rows: 0, totalIn: 0, totalOut: 0 };
    t.rows++;
    if (r.direction === "in") t.totalIn += r.amount;
    else t.totalOut += r.amount;
    map.set(r.account.name, t);
  }
  return [...map.values()].sort((a, b) => a.account.name.localeCompare(b.account.name));
}
