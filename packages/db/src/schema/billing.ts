import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./_common";
import { user } from "./auth";
import { customers, subscriptions } from "./customers";
import { cashAccounts } from "./finance";
import { staff } from "./system";

/**
 * Pembayaran (menggantikan LOG Payment + Kasir Pembayaran).
 * periodStart = "Jatuh Tempo Sebelumnya" (dasar), periodEnd = jatuh tempo baru.
 * previousDueDate/previousIsolatedSince/restoredFromIsolation menyimpan keadaan layanan sebelum
 * pembayaran supaya pembatalan (void) bisa mengembalikannya persis. Pembayaran tidak pernah dihapus.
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
    /** Nominal normal (harga paket x periode) bila admin mengisi nominal manual; null = nominal normal. */
    normalAmount: integer(),
    /** Alasan nominal manual (wajib bila normalAmount terisi). */
    amountOverrideReason: text(),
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
    voidedBy: text().references(() => user.id, { onDelete: "set null" }),
    /** Header Idempotency-Key dari kasir: klik ganda / kirim ulang tidak pernah membuat dua pembayaran. */
    idempotencyKey: text().unique(),
    /** Jatuh tempo layanan sebelum pembayaran ini (dikembalikan saat dibatalkan). */
    previousDueDate: date({ mode: "string" }),
    /** Layanan sedang isolir dan dibuka kembali oleh pembayaran ini. */
    restoredFromIsolation: boolean().notNull().default(false),
    previousIsolatedSince: date({ mode: "string" }),
    ...timestamps,
  },
  (t) => [index().on(t.customerId, t.paidAt), index().on(t.paidAt), index().on(t.subscriptionId, t.createdAt)],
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

/**
 * Riwayat job harian penagihan (apps/worker): isolir jatuh tempo, reminder H-n, batas masa isolir.
 * Job terjadwal paling banyak satu baris per (name, businessDate): indeks unik parsial di bawah
 * menjadi kunci dedupe, jadi worker yang restart atau worker kedua tidak pernah menjalankannya dua
 * kali. Jalankan manual ("Jalankan sekarang") selalu menambah baris sendiri; job-nya idempoten.
 */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    name: text().$type<"isolation" | "reminders" | "deadline">().notNull(),
    /** Tanggal bisnis (Asia/Jakarta) yang diproses. */
    businessDate: date({ mode: "string" }).notNull(),
    trigger: text().$type<"schedule" | "manual">().notNull().default("schedule"),
    status: text().$type<"running" | "success" | "failed">().notNull().default("running"),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    /** Hitungan hasil (diisolir, dilewati, reminder dibuat, kandidat, ...). */
    counts: jsonb().$type<Record<string, number>>().notNull().default({}),
    error: text(),
    requestedBy: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("job_runs_schedule_once").on(t.name, t.businessDate).where(sql`${t.trigger} = 'schedule'`),
    index().on(t.startedAt),
  ],
);
