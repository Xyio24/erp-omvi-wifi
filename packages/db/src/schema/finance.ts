import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgTable, text, timestamp, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers } from "./customers";
import { staff } from "./system";
import { workOrders } from "./workorders";

/** Akun kas: Kas Tunai, Rekening BRI, DANA, ... (menggantikan tab CASH/TRANSFER di LOG UANG WIFI). */
export const cashAccounts = pgTable("cash_accounts", {
  id: id(),
  name: text().notNull().unique(),
  type: text().$type<"cash" | "bank" | "ewallet">().notNull(),
  accountNumber: text(),
  holderName: text(),
  openingBalance: integer().notNull().default(0),
  active: boolean().notNull().default(true),
  ...timestamps,
});

export const cashCategories = pgTable("cash_categories", {
  id: id(),
  name: text().notNull().unique(),
  direction: text().$type<"in" | "out" | "both">().notNull(),
  /** Kategori sistem (dibuat otomatis, mis. "Pembayaran Pelanggan") tidak boleh dihapus/diganti nama. */
  system: boolean().notNull().default(false),
  /** Kunci stabil kategori sistem (lihat SYSTEM_CASH_CATEGORIES di @omvi/core); null = buatan pengguna. */
  systemKey: text().unique(),
  /** Tidak dihitung di laporan laba rugi (transfer antar akun, kasbon, modal/prive). */
  excludeFromPnl: boolean().notNull().default(false),
  /** Kategori nonaktif tidak bisa dipilih untuk entri baru, tetapi tetap muncul di laporan lama. */
  active: boolean().notNull().default(true),
  ...timestamps,
});

/**
 * Mutasi kas. Transfer antar akun = 2 baris (out & in) dengan transferGroupId yang sama.
 * refType/refId menautkan ke pembayaran, komisi, pembelian, dsb.
 * Nominal tidak pernah diubah: koreksi = baris pembalik dengan reversalOfId = baris asli.
 */
export const cashTransactions = pgTable(
  "cash_transactions",
  {
    id: id(),
    accountId: uuid()
      .notNull()
      .references(() => cashAccounts.id, { onDelete: "restrict" }),
    direction: text().$type<"in" | "out">().notNull(),
    amount: integer().notNull(),
    txDate: date({ mode: "string" }).notNull(),
    categoryId: uuid().references(() => cashCategories.id, { onDelete: "set null" }),
    description: text().notNull(),
    transferGroupId: uuid(),
    refType: text(),
    refId: uuid(),
    customerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    /** Pegawai terkait (fee, kasbon). */
    staffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    /** Sumber/tujuan dana teks bebas dari sheet lama (mis. nama bank, layanan transfer, atau orang). */
    counterparty: text(),
    picLabel: text(),
    needsReview: boolean().notNull().default(false),
    /** Baris koreksi: menunjuk baris asli yang dibalik (satu baris asli hanya bisa dibalik sekali). */
    reversalOfId: uuid()
      .unique()
      .references((): AnyPgColumn => cashTransactions.id, { onDelete: "restrict" }),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index().on(t.accountId, t.txDate),
    index().on(t.refType, t.refId),
    index().on(t.txDate),
    index().on(t.transferGroupId),
    check("cash_transactions_amount_positive", sql`${t.amount} > 0`),
    check("cash_transactions_direction_valid", sql`${t.direction} in ('in', 'out')`),
  ],
);

/** Fee PSB teknisi, fee AE/sales, cashback pelanggan. Dibayar lewat cash_transactions. */
export const commissions = pgTable(
  "commissions",
  {
    id: id(),
    staffId: uuid().references(() => staff.id, { onDelete: "restrict" }),
    customerId: uuid().references(() => customers.id, { onDelete: "set null" }),
    workOrderId: uuid().references(() => workOrders.id, { onDelete: "set null" }),
    type: text().$type<"psb_fee" | "ae_fee" | "cashback" | "other">().notNull(),
    amount: integer().notNull(),
    status: text().$type<"accrued" | "paid" | "cancelled">().notNull().default("accrued"),
    paidTransactionId: uuid().references(() => cashTransactions.id, { onDelete: "set null" }),
    /** Satu kali pembayaran (bisa beberapa fee): baris kas refType "commission_payout" memakai refId = payoutId. */
    payoutId: uuid(),
    paidDate: date({ mode: "string" }),
    /** Bagian fee yang dipotong untuk melunasi kasbon (tidak keluar dari kas). */
    deductedAmount: integer().notNull().default(0),
    notes: text(),
    cancelReason: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index().on(t.staffId, t.status),
    index().on(t.payoutId),
    index().on(t.workOrderId),
    check("commissions_amount_positive", sql`${t.amount} > 0`),
    check("commissions_deducted_range", sql`${t.deductedAmount} >= 0 and ${t.deductedAmount} <= ${t.amount}`),
  ],
);

/** Kasbon pegawai: uang keluar dari kas (refType "staff_advance"), dilunasi tunai atau potong fee. */
export const staffAdvances = pgTable(
  "staff_advances",
  {
    id: id(),
    staffId: uuid()
      .notNull()
      .references(() => staff.id, { onDelete: "restrict" }),
    amount: integer().notNull(),
    advanceDate: date({ mode: "string" }).notNull(),
    description: text().notNull(),
    /** Baris kas keluar saat kasbon diberikan. */
    cashTransactionId: uuid().references(() => cashTransactions.id, { onDelete: "restrict" }),
    status: text().$type<"open" | "settled" | "cancelled">().notNull().default("open"),
    cancelReason: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index().on(t.staffId, t.status), check("staff_advances_amount_positive", sql`${t.amount} > 0`)],
);

/**
 * Pengembalian kasbon: tunai (baris kas masuk, refType "advance_repayment") atau potong fee
 * (tertaut ke komisi yang dibayar, tanpa baris kas). Dibatalkan = voidedAt terisi (tidak dihapus).
 */
export const advanceRepayments = pgTable(
  "advance_repayments",
  {
    id: id(),
    advanceId: uuid()
      .notNull()
      .references(() => staffAdvances.id, { onDelete: "restrict" }),
    amount: integer().notNull(),
    repaymentDate: date({ mode: "string" }).notNull(),
    method: text().$type<"cash" | "commission_deduction">().notNull(),
    cashTransactionId: uuid().references(() => cashTransactions.id, { onDelete: "restrict" }),
    commissionId: uuid().references(() => commissions.id, { onDelete: "restrict" }),
    notes: text(),
    voidedAt: timestamp({ withTimezone: true }),
    voidReason: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.advanceId),
    index().on(t.commissionId),
    check("advance_repayments_amount_positive", sql`${t.amount} > 0`),
    check(
      "advance_repayments_method_link",
      sql`(${t.method} = 'cash' and ${t.cashTransactionId} is not null and ${t.commissionId} is null)
        or (${t.method} = 'commission_deduction' and ${t.commissionId} is not null and ${t.cashTransactionId} is null)`,
    ),
  ],
);
