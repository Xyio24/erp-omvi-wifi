import { boolean, date, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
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
  /** Kategori sistem (dibuat otomatis, mis. "Pembayaran Pelanggan") tidak boleh dihapus. */
  system: boolean().notNull().default(false),
  ...timestamps,
});

/**
 * Mutasi kas. Transfer antar akun = 2 baris (out & in) dengan transferGroupId yang sama.
 * refType/refId menautkan ke pembayaran, komisi, pembelian, dsb.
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
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index().on(t.accountId, t.txDate), index().on(t.refType, t.refId)],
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
    notes: text(),
    ...timestamps,
  },
  (t) => [index().on(t.staffId, t.status)],
);
