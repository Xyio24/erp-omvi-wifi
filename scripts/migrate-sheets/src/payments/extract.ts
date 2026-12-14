/**
 * Ekstraksi riwayat pembayaran dari DATABASE ALL → "LOG Payment" (jurnal kasir lama).
 *
 *   B ID Pelanggan · C Payment Date (tanggal + jam, WIB) · D Payment Before (= "Jatuh Tempo Sebelumnya")
 *   E metode ("Tunai" / "Rekening BRI"; judul kolomnya keliru "Konfirmasi Pembayaran Pertama")
 *   F PIC kasir · G Tgl Bukti Transfer · H Nominal · I Type Customer ("kasir Pembayaran" / "WO PSB") · J Status
 *
 * Periode mengikuti rumus Kasir Pembayaran lama: dasar = Payment Before (kosong untuk PSB = tanggal bayar),
 * jatuh tempo baru = dasar + siklus tagihan (setting billing.cycleDays; default 30 hari).
 *
 * Kode kuitansi migrasi: MIG-<ID pelanggan>-<YYYYMMDD>[-n]. Deterministik (bukan counter KW), jadi
 * menjalankan ulang tidak membuat duplikat dan nomor KW untuk transaksi baru tidak terpakai.
 *
 * Fungsi ini murni (tanpa database).
 */
import { addDays, compareDates, DEFAULT_CYCLE_DAYS, diffDays, type LocalDate } from "@omvi/core";
import { parseAmount } from "../amounts";
import { accountFromLabel, methodOf, type AccountRef } from "../cash/accounts";
import { at, type Issues } from "../issues";
import { parseSheetDate, sheetInstant } from "../sheet-dates";
import { customerCode, isBlank, text } from "../values";
import { assertHeaders, cell, getSheet, type Row, type Workbook } from "../workbook";

export const SHEET_PAYMENTS = "LOG Payment";
const HEADER_ROW = 7;
/** Baris 8 berisi penanda "###" di bawah judul kolom. */
const FIRST_ROW = 9;
/** Jatuh tempo sebelumnya lebih jauh dari ini dari tanggal bayar dianggap salah ketik. */
const MAX_PERIOD_GAP_DAYS = 400;

export interface PlannedPayment {
  /** Nomor kuitansi migrasi, unik & deterministik. */
  code: string;
  customerCode: string;
  paidAt: Date;
  paidOn: LocalDate;
  proofDate: LocalDate | null;
  periodStart: LocalDate;
  periodEnd: LocalDate;
  amount: number;
  method: "cash" | "transfer";
  /** Akun kas tujuan (dari kolom metode); null bila tidak dikenali. */
  account: AccountRef | null;
  methodLabel: string | null;
  cashierLabel: string | null;
  /** true untuk pembayaran pertama saat PSB (Type Customer "WO PSB"). */
  firstPayment: boolean;
  row: number;
  /** Alamat sel ID pelanggan. */
  where: string;
}

export interface PaymentPlan {
  payments: PlannedPayment[];
  file: string;
  counts: { rows: number; skipped: number };
  totals: { amount: number; cash: number; transfer: number };
}

export function extractPayments(dbAll: Workbook, issues: Issues, options: { today: LocalDate; cycleDays?: number }): PaymentPlan {
  const cycleDays = options.cycleDays ?? DEFAULT_CYCLE_DAYS;
  const rows = getSheet(dbAll, SHEET_PAYMENTS);
  assertHeaders(
    rows,
    HEADER_ROW,
    { B: "ID Pelanggan", C: "Payment Date", D: "Payment Before", E: "Konf", F: "PIC", G: "Tgl Bukti", H: "Nominal", I: "Type Customer" },
    SHEET_PAYMENTS,
  );

  const payments: PlannedPayment[] = [];
  let rowCount = 0;
  let skipped = 0;
  const seen = new Map<string, PlannedPayment>();
  const perDay = new Map<string, number>();

  for (let i = FIRST_ROW - 1; i < rows.length; i++) {
    const row = rows[i]!;
    if (["B", "C", "H"].every((c) => isBlank(cell(row, c)) || text(cell(row, c)) === null)) continue;
    rowCount++;
    const r = i + 1;
    const p = readPayment(row, r, issues, options.today, cycleDays);
    if (!p) {
      skipped++;
      continue;
    }
    const dupKey = `${p.customerCode}#${p.paidAt.toISOString()}#${p.amount}`;
    const dup = seen.get(dupKey);
    if (dup) {
      issues.warn(p.where, `Baris ganda dengan ${dup.where} (ID, waktu bayar & nominal sama); dilewati`, p.customerCode);
      skipped++;
      continue;
    }
    seen.set(dupKey, p);
    const dayKey = `${p.customerCode}#${p.paidOn}`;
    const n = (perDay.get(dayKey) ?? 0) + 1;
    perDay.set(dayKey, n);
    if (n > 1) {
      p.code = `${p.code}-${n}`;
      issues.info(p.where, `Pembayaran ke-${n} pada hari yang sama untuk ID ini; kode ${p.code}`, p.customerCode);
    }
    payments.push(p);
  }

  const sum = (f: (p: PlannedPayment) => boolean) => payments.filter(f).reduce((s, p) => s + p.amount, 0);
  return {
    payments,
    file: dbAll.file,
    counts: { rows: rowCount, skipped },
    totals: { amount: sum(() => true), cash: sum((p) => p.method === "cash"), transfer: sum((p) => p.method === "transfer") },
  };
}

function readPayment(row: Row, r: number, issues: Issues, today: LocalDate, cycleDays: number): PlannedPayment | null {
  const where = (col: string) => at(SHEET_PAYMENTS, col, r);
  const rawCode = cell(row, "B");
  const code = customerCode(rawCode);
  if (!code) {
    issues.warn(where("B"), text(rawCode) ? `ID pelanggan "${text(rawCode)}" bukan angka; baris dilewati` : "ID pelanggan kosong; baris dilewati");
    return null;
  }
  const paidAt = sheetInstant(cell(row, "C"));
  const paidOn = parseSheetDate(cell(row, "C"));
  if (!paidAt || !paidOn) {
    issues.warn(where("C"), "Tanggal pembayaran kosong atau tidak terbaca; baris dilewati", code);
    return null;
  }
  const amount = parseAmount(cell(row, "H"));
  if (amount.invalid || amount.value === null || amount.value <= 0) {
    issues.warn(where("H"), `Nominal ${JSON.stringify(text(cell(row, "H")))} tidak valid; baris dilewati`, code);
    return null;
  }
  if (amount.rounded) issues.info(where("H"), `Nominal dibulatkan menjadi ${amount.value}`, code);
  if (compareDates(paidOn, today) > 0) issues.warn(where("C"), `Tanggal pembayaran ${paidOn} di masa depan`, code);

  // ----- Periode -----
  const beforeCell = cell(row, "D");
  let periodStart = parseSheetDate(beforeCell);
  if (!periodStart && text(beforeCell) !== null) {
    issues.warn(where("D"), `Payment Before "${text(beforeCell)}" tidak terbaca; periode dihitung dari tanggal bayar`, code);
  }
  if (periodStart && Math.abs(diffDays(paidOn, periodStart)) > MAX_PERIOD_GAP_DAYS) {
    issues.warn(where("D"), `Payment Before ${periodStart} terlalu jauh dari tanggal bayar ${paidOn}; periksa tahunnya`, code);
  }
  periodStart ??= paidOn;
  const periodEnd = addDays(periodStart, cycleDays);

  // ----- Metode & akun -----
  const methodLabel = text(cell(row, "E"));
  const proofDate = parseSheetDate(cell(row, "G"));
  if (!proofDate && text(cell(row, "G")) !== null) issues.warn(where("G"), `Tanggal bukti transfer "${text(cell(row, "G"))}" tidak terbaca`, code);
  const account = accountFromLabel(methodLabel);
  let method: "cash" | "transfer";
  if (account) {
    method = methodOf(account);
  } else {
    method = proofDate ? "transfer" : "cash";
    issues.warn(
      where("E"),
      methodLabel
        ? `Metode "${methodLabel}" tidak dikenali; dianggap ${method === "cash" ? "tunai" : "transfer"} tanpa akun kas`
        : `Metode kosong; dianggap ${method === "cash" ? "tunai" : "transfer"} tanpa akun kas`,
      code,
    );
  }

  const typeLabel = text(cell(row, "I"));
  return {
    code: `MIG-${code}-${paidOn.replace(/-/g, "")}`,
    customerCode: code,
    paidAt,
    paidOn,
    // Form kasir lama selalu mengisi Tgl Bukti Transfer; untuk pembayaran tunai tidak bermakna
    proofDate: method === "transfer" ? proofDate : null,
    periodStart,
    periodEnd,
    amount: amount.value,
    method,
    account,
    methodLabel,
    cashierLabel: text(cell(row, "F")),
    firstPayment: /psb/i.test(typeLabel ?? ""),
    row: r,
    where: where("B"),
  };
}
