/**
 * Query buku kas: daftar mutasi dengan saldo berjalan, filter, total, saldo awal/akhir periode.
 * Saldo berjalan dihitung dengan window function atas SELURUH mutasi (bukan hanya yang lolos
 * filter), jadi kolom saldo selalu = saldo akun (atau gabungan semua akun) setelah baris itu.
 */
import { cashTransactionLock, escapeLikePattern } from "@omvi/core";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from "@omvi/db";
import { cashAccounts, cashCategories, cashTransactions, customers, staff, user as userTable } from "@omvi/db/schema";
import { db } from "../../db";
import { signedAmount, sumNum } from "./shared";

export interface LedgerFilters {
  accountId?: string;
  from?: string;
  to?: string;
  /** "none" = tanpa kategori (mis. hasil migrasi yang belum dipetakan). */
  categoryId?: string;
  direction?: "in" | "out";
  needsReview?: boolean;
  staffId?: string;
  customerId?: string;
  q?: string;
  ids?: readonly string[];
}

export interface LedgerPage {
  sort: "asc" | "desc";
  limit: number;
  offset: number;
}

function conditions(f: LedgerFilters): SQL[] {
  const conds: SQL[] = [];
  if (f.accountId) conds.push(eq(cashTransactions.accountId, f.accountId));
  if (f.from) conds.push(gte(cashTransactions.txDate, f.from));
  if (f.to) conds.push(lte(cashTransactions.txDate, f.to));
  if (f.categoryId === "none") conds.push(isNull(cashTransactions.categoryId));
  else if (f.categoryId) conds.push(eq(cashTransactions.categoryId, f.categoryId));
  if (f.direction) conds.push(eq(cashTransactions.direction, f.direction));
  if (f.needsReview !== undefined) conds.push(eq(cashTransactions.needsReview, f.needsReview));
  if (f.staffId) conds.push(eq(cashTransactions.staffId, f.staffId));
  if (f.customerId) conds.push(eq(cashTransactions.customerId, f.customerId));
  if (f.ids) conds.push(inArray(cashTransactions.id, [...f.ids]));
  if (f.q) {
    const p = `%${escapeLikePattern(f.q)}%`;
    conds.push(
      or(
        ilike(cashTransactions.description, p),
        ilike(cashTransactions.counterparty, p),
        ilike(cashTransactions.picLabel, p),
        ilike(customers.name, p),
        ilike(customers.code, p),
        ilike(staff.name, p),
      )!,
    );
  }
  return conds;
}

const ORDER = sql`order by ${cashTransactions.txDate}, ${cashTransactions.createdAt}, ${cashTransactions.id}`;

/** Saldo awal akun (atau semua akun) + Σ mutasi sebelum `before` / sampai `through`. */
export async function balanceAt(accountId: string | undefined, bound: { before?: string; through?: string } = {}): Promise<number> {
  const [opening] = await db
    .select({ v: sumNum(sql`${cashAccounts.openingBalance}`) })
    .from(cashAccounts)
    .where(accountId ? eq(cashAccounts.id, accountId) : undefined);
  const conds: SQL[] = [];
  if (accountId) conds.push(eq(cashTransactions.accountId, accountId));
  if (bound.before) conds.push(lt(cashTransactions.txDate, bound.before));
  if (bound.through) conds.push(lte(cashTransactions.txDate, bound.through));
  const [delta] = await db
    .select({ v: sumNum(signedAmount) })
    .from(cashTransactions)
    .where(conds.length ? and(...conds) : undefined);
  return (opening?.v ?? 0) + (delta?.v ?? 0);
}

export async function queryLedger(f: LedgerFilters, page: LedgerPage) {
  // Hanya satu jendela yang dibutuhkan: saldo akun (bila difilter akun; baris akun lain tak perlu dipindai)
  // atau saldo gabungan semua akun. Dua jendela atas seluruh buku kas dulu dihitung tiap permintaan.
  const ledger = db.$with("ledger").as(
    db
      .select({
        txId: sql<string>`${cashTransactions.id}`.as("tx_id"),
        running: (f.accountId
          ? sql<number>`(sum(${signedAmount}) over (partition by ${cashTransactions.accountId} ${ORDER}))::float8`
          : sql<number>`(sum(${signedAmount}) over (${ORDER}))::float8`
        ).as("running"),
      })
      .from(cashTransactions)
      .where(f.accountId ? eq(cashTransactions.accountId, f.accountId) : undefined),
  );
  const where = and(...conditions(f));
  const dir = page.sort === "asc" ? asc : desc;
  // Halaman dipilih lebih dulu (hanya id), supaya subquery per baris di bawah hanya dihitung untuk baris yang tampil
  const pageIds = db.$with("page_ids").as(
    db
      .select({ id: sql<string>`${cashTransactions.id}`.as("page_tx_id") })
      .from(cashTransactions)
      .leftJoin(customers, eq(customers.id, cashTransactions.customerId))
      .leftJoin(staff, eq(staff.id, cashTransactions.staffId))
      .where(where)
      .orderBy(dir(cashTransactions.txDate), dir(cashTransactions.createdAt), dir(cashTransactions.id))
      .limit(page.limit)
      .offset(page.offset),
  );

  const [rows, [agg], [opening]] = await Promise.all([
    db
      .with(pageIds, ledger)
      .select({
        id: cashTransactions.id,
        accountId: cashTransactions.accountId,
        accountName: cashAccounts.name,
        direction: cashTransactions.direction,
        amount: cashTransactions.amount,
        txDate: cashTransactions.txDate,
        categoryId: cashTransactions.categoryId,
        categoryName: cashCategories.name,
        categorySystemKey: cashCategories.systemKey,
        description: cashTransactions.description,
        counterparty: cashTransactions.counterparty,
        picLabel: cashTransactions.picLabel,
        transferGroupId: cashTransactions.transferGroupId,
        refType: cashTransactions.refType,
        refId: cashTransactions.refId,
        customerId: cashTransactions.customerId,
        customerCode: customers.code,
        customerName: customers.name,
        staffId: cashTransactions.staffId,
        staffName: staff.name,
        needsReview: cashTransactions.needsReview,
        reversalOfId: cashTransactions.reversalOfId,
        reversedById: sql<string | null>`(select r.id from ${cashTransactions} r where r.reversal_of_id = ${cashTransactions.id})`,
        transferPeerAccountName: sql<string | null>`(select a2.name from ${cashTransactions} t2 join ${cashAccounts} a2 on a2.id = t2.account_id
          where t2.transfer_group_id = ${cashTransactions.transferGroupId} and t2.id <> ${cashTransactions.id} limit 1)`,
        attachmentCount: sql<number>`(select count(*) from attachments at where at.owner_type = 'cash_transaction' and at.owner_id = ${cashTransactions.id})::int`,
        createdAt: cashTransactions.createdAt,
        createdByName: userTable.name,
        openingBalance: cashAccounts.openingBalance,
        running: ledger.running,
      })
      .from(pageIds)
      .innerJoin(cashTransactions, eq(cashTransactions.id, pageIds.id))
      .innerJoin(ledger, eq(ledger.txId, cashTransactions.id))
      .innerJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
      .leftJoin(cashCategories, eq(cashCategories.id, cashTransactions.categoryId))
      .leftJoin(customers, eq(customers.id, cashTransactions.customerId))
      .leftJoin(staff, eq(staff.id, cashTransactions.staffId))
      .leftJoin(userTable, eq(userTable.id, cashTransactions.createdBy))
      .orderBy(dir(cashTransactions.txDate), dir(cashTransactions.createdAt), dir(cashTransactions.id)),
    db
      .select({
        total: count(),
        totalIn: sumNum(sql`case when ${cashTransactions.direction} = 'in' then ${cashTransactions.amount} else 0 end`),
        totalOut: sumNum(sql`case when ${cashTransactions.direction} = 'out' then ${cashTransactions.amount} else 0 end`),
      })
      .from(cashTransactions)
      .leftJoin(customers, eq(customers.id, cashTransactions.customerId))
      .leftJoin(staff, eq(staff.id, cashTransactions.staffId))
      .where(where),
    db.select({ v: sumNum(sql`${cashAccounts.openingBalance}`) }).from(cashAccounts),
  ]);

  const allOpening = opening?.v ?? 0;
  return {
    rows: rows.map(({ openingBalance, running, ...r }) => ({
      ...r,
      runningBalance: f.accountId ? openingBalance + running : allOpening + running,
      lock: cashTransactionLock(r),
    })),
    total: agg?.total ?? 0,
    totalIn: agg?.totalIn ?? 0,
    totalOut: agg?.totalOut ?? 0,
  };
}

export type LedgerRow = Awaited<ReturnType<typeof queryLedger>>["rows"][number];
