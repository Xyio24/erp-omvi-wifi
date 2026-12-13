import { date, index, integer, pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers, subscriptions } from "./customers";
import { cashAccounts } from "./finance";
import { staff } from "./system";

/**
 * Pembayaran (menggantikan LOG Payment + Kasir Pembayaran).
 * periodStart = "Jatuh Tempo Sebelumnya" (dasar), periodEnd = jatuh tempo baru.
 */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    /** Nomor kuitansi, mis. KW-2612-0001 */
    code: text().notNull().unique(),
    customerId: uuid()
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    subscriptionId: uuid().references(() => subscriptions.id, { onDelete: "restrict" }),
    amount: integer().notNull(),
    method: text().$type<"cash" | "transfer" | "gateway">().notNull(),
    cashAccountId: uuid().references(() => cashAccounts.id, { onDelete: "restrict" }),
    paidAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Tanggal pada bukti transfer. */
    proofDate: date({ mode: "string" }),
    periodStart: date({ mode: "string" }),
    periodEnd: date({ mode: "string" }),
    periods: smallint().notNull().default(1),
    source: text().$type<"psb" | "cashier" | "gateway" | "migration">().notNull(),
    cashierStaffId: uuid().references(() => staff.id, { onDelete: "set null" }),
    cashierLabel: text(),
    notes: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    voidedAt: timestamp({ withTimezone: true }),
    voidReason: text(),
    ...timestamps,
  },
  (t) => [index().on(t.customerId, t.paidAt), index().on(t.paidAt)],
);

/** Riwayat isolir / buka isolir beserta hasil eksekusi ke MikroTik. */
export const isolationEvents = pgTable(
  "isolation_events",
  {
    id: id(),
    subscriptionId: uuid()
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    action: text().$type<"isolate" | "restore">().notNull(),
    reason: text().$type<"overdue" | "payment" | "manual">().notNull(),
    result: text().$type<"ok" | "failed" | "skipped" | "dry_run">().notNull(),
    detail: text(),
    actorUserId: text().references(() => user.id, { onDelete: "set null" }),
    executedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.subscriptionId, t.executedAt)],
);
