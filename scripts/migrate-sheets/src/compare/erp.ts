/**
 * Pembacaan data ERP untuk perbandingan parallel run. HANYA SELECT: seluruh pembacaan dijalankan di transaksi
 * "read only" (readOnly) sehingga PostgreSQL sendiri menolak tulisan apa pun, bukan hanya konvensi kode.
 */
import type { LocalDate } from "@omvi/core";
import { and, eq, gte, isNull, lte, sql, type Db, type DbOrTx } from "@omvi/db";
import { cashAccounts, cashTransactions, customers, items, onuDevices, payments, settings, subscriptions } from "@omvi/db/schema";
import { normalizeKey, type CashTotals, type ErpCustomer, type OntLine, type PaymentLine, type StatusClass, type StockItemLine } from "./compare";

/** Jalankan `fn` di transaksi read-only (PostgreSQL menolak INSERT/UPDATE/DELETE di dalamnya). */
export function readOnly<T>(db: Db, fn: (tx: DbOrTx) => Promise<T>): Promise<T> {
  return db.transaction(fn, { accessMode: "read only" });
}

const WIB_DATE = (col: unknown) => sql`((${col}) at time zone 'Asia/Jakarta')::date`;

export interface ErpSettings {
  cycleDays: number;
  isolationMode: "manual" | "auto";
}

export async function readErpSettings(tx: DbOrTx): Promise<ErpSettings> {
  const rows = await tx.select({ key: settings.key, value: settings.value }).from(settings).where(sql`${settings.key} in ('billing', 'isolation')`);
  const billing = rows.find((r) => r.key === "billing")?.value as { cycleDays?: unknown } | undefined;
  const isolation = rows.find((r) => r.key === "isolation")?.value as { mode?: unknown } | undefined;
  const cycleDays = typeof billing?.cycleDays === "number" && Number.isInteger(billing.cycleDays) && billing.cycleDays > 0 ? billing.cycleDays : 30;
  return { cycleDays, isolationMode: isolation?.mode === "auto" ? "auto" : "manual" };
}

function classOf(status: string, isFasum: boolean): StatusClass {
  if (status === "terminated") return "berhenti";
  if (isFasum) return "fasum";
  switch (status) {
    case "active":
      return "aktif";
    case "isolated":
      return "isolir";
    case "pending_install":
      return "menunggu_pasang";
    default:
      return "ditangguhkan";
  }
}

/** Layanan terbaik per pelanggan: yang belum berhenti dan username PPPoE-nya = ID pelanggan, atau yang pertama. */
export async function loadErpCustomers(tx: DbOrTx): Promise<ErpCustomer[]> {
  const rows = await tx
    .select({
      code: customers.code,
      status: subscriptions.status,
      isFasum: subscriptions.isFasum,
      nextDueDate: subscriptions.nextDueDate,
      deferredUntil: subscriptions.isolationDeferredUntil,
      pppoe: subscriptions.pppoeUsername,
      customerId: customers.id,
    })
    .from(customers)
    .innerJoin(subscriptions, eq(subscriptions.customerId, customers.id));

  const last = await tx
    .select({
      customerId: payments.customerId,
      paidOn: sql<string>`max(${WIB_DATE(payments.paidAt)})::text`,
      source: sql<string>`(array_agg(${payments.source} order by ${payments.paidAt} desc))[1]`,
    })
    .from(payments)
    .where(isNull(payments.voidedAt))
    .groupBy(payments.customerId);
  const lastByCustomer = new Map(last.map((l) => [l.customerId, l]));

  const byCode = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const cur = byCode.get(r.code);
    // Layanan yang masih hidup menang atas yang berhenti; sama-sama hidup: yang username-nya sama dengan ID
    const better = !cur || (cur.status === "terminated" && r.status !== "terminated") || (r.status !== "terminated" && cur.pppoe !== cur.code && r.pppoe === r.code);
    if (better) byCode.set(r.code, r);
  }
  return [...byCode.values()].map((r) => {
    const lp = lastByCustomer.get(r.customerId);
    return {
      code: r.code,
      cls: classOf(r.status, r.isFasum),
      nextDueDate: r.nextDueDate,
      deferredUntil: r.deferredUntil,
      lastPaymentOn: lp?.paidOn ?? null,
      lastPaymentSource: lp?.source ?? null,
    };
  });
}

/** Pembayaran yang TIDAK dibatalkan dengan tanggal bayar (WIB) di dalam periode. */
export async function loadErpPayments(tx: DbOrTx, range: { from: LocalDate; to: LocalDate }): Promise<PaymentLine[]> {
  const rows = await tx
    .select({
      code: customers.code,
      paidOn: sql<string>`${WIB_DATE(payments.paidAt)}::text`,
      amount: payments.amount,
      normalAmount: payments.normalAmount,
      account: cashAccounts.name,
      source: payments.source,
    })
    .from(payments)
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
    .where(and(isNull(payments.voidedAt), sql`${WIB_DATE(payments.paidAt)} between ${range.from}::date and ${range.to}::date`));
  return rows.map((r) => ({ customerCode: r.code, paidOn: r.paidOn, amount: r.amount, account: r.account, ref: r.source, normalAmount: r.normalAmount }));
}

/** Semua pelanggan yang dikenal ERP (untuk membedakan "belum dicatat" dari "pelanggan tidak ada"). */
export async function loadErpCustomerCodes(tx: DbOrTx): Promise<Set<string>> {
  const rows = await tx.select({ code: customers.code }).from(customers);
  return new Set(rows.map((r) => r.code));
}

/** Total uang masuk/keluar per akun kas dalam periode (koreksi/pembalik ikut terhitung sebagai baris biasa). */
export async function loadErpCash(tx: DbOrTx, range: { from: LocalDate; to: LocalDate }): Promise<CashTotals[]> {
  const rows = await tx
    .select({
      account: cashAccounts.name,
      totalIn: sql<number>`coalesce(sum(case when ${cashTransactions.direction} = 'in' then ${cashTransactions.amount} else 0 end), 0)::bigint`,
      totalOut: sql<number>`coalesce(sum(case when ${cashTransactions.direction} = 'out' then ${cashTransactions.amount} else 0 end), 0)::bigint`,
    })
    .from(cashTransactions)
    .innerJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
    .where(and(gte(cashTransactions.txDate, range.from), lte(cashTransactions.txDate, range.to)))
    .groupBy(cashAccounts.name);
  return rows.map((r) => ({ account: r.account, totalIn: Number(r.totalIn), totalOut: Number(r.totalOut) }));
}

/** Akun kas yang ada di ERP (akun tanpa mutasi pada periode tetap muncul dengan total 0). */
export async function loadErpCashAccounts(tx: DbOrTx): Promise<{ name: string; openingBalance: number }[]> {
  return tx.select({ name: cashAccounts.name, openingBalance: cashAccounts.openingBalance }).from(cashAccounts).where(eq(cashAccounts.active, true));
}

export async function loadErpStock(tx: DbOrTx): Promise<{ items: StockItemLine[]; onts: OntLine[] }> {
  const itemRows = await tx
    .select({
      name: items.name,
      brand: items.brand,
      qty: sql<number>`(select qty from stock_balances b where b.item_id = ${items.id})`,
    })
    .from(items)
    .where(and(eq(items.active, true), eq(items.isSerialized, false)));
  const onuRows = await tx.select({ sn: onuDevices.gponSn, status: onuDevices.status }).from(onuDevices);
  return {
    items: itemRows.map((r) => ({ key: normalizeKey(r.name, r.brand), name: r.name, brand: r.brand, qty: Number(r.qty ?? 0) })),
    onts: onuRows.map((r) => ({ sn: r.sn, status: r.status })),
  };
}
