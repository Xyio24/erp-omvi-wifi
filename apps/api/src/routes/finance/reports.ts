/**
 * Laporan keuangan. Semua tanggal adalah tanggal lokal Asia/Jakarta (txDate = tanggal buku kas;
 * waktu pembayaran dikonversi ke Asia/Jakarta). Periode bawaan: bulan berjalan.
 *
 * - Arus kas      : masuk/keluar per kategori & per akun (admin). Baris koreksi mengurangi sisi
 *                   baris aslinya (lihat effectiveIn/effectiveOut).
 * - Laba rugi     : sederhana berbasis kas (admin). Pendapatan = pembayaran pelanggan + pemasukan
 *                   lain; beban per kategori. Kategori "tidak dihitung di laba rugi" (transfer,
 *                   kasbon, modal/prive) diabaikan. Potongan kasbon dari fee ikut dihitung sebagai
 *                   beban fee (uang fee "dibayar" dengan melunasi kasbon).
 * - Rekening koran: mutasi satu akun + saldo berjalan (admin & kasir).
 * - Setoran kasir : tunai yang diterima tiap kasir vs yang sudah masuk akun kas (admin & kasir).
 */
import { COMMISSION_CATEGORY, monthRange, SYSTEM_CASH_CATEGORIES, type CommissionType } from "@omvi/core";
import { and, asc, eq, gte, isNull, lte, sql } from "@omvi/db";
import {
  advanceRepayments,
  cashAccounts,
  cashCategories,
  cashTransactions,
  commissions,
  payments,
  staff,
} from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../../db";
import { v } from "../../lib/validate";
import type { AuthedEnv } from "../../types";
import { balanceAt, queryLedger } from "./ledger-query";
import { canManageFinance, canReadFinance, effectiveIn, effectiveOut, periodSchema, sumNum, today } from "./shared";

/** Batas baris rekening koran per permintaan (cukup untuk beberapa tahun data ISP kecil). */
export const STATEMENT_LIMIT = 10_000;

function resolvePeriod(p: { from?: string; to?: string }) {
  const month = monthRange(today());
  return { from: p.from ?? month.from, to: p.to ?? month.to };
}

const CashFlowQuery = periodSchema.and(z.object({ accountId: z.uuid().optional() }));
const StatementQuery = periodSchema.and(z.object({ accountId: z.uuid("Akun kas wajib dipilih") }));

export const reportRoutes = new Hono<AuthedEnv>()
  .get("/cash-flow", canManageFinance, v("query", CashFlowQuery), async (c) => {
    const q = c.req.valid("query");
    const { from, to } = resolvePeriod(q);
    const inPeriod = and(
      gte(cashTransactions.txDate, from),
      lte(cashTransactions.txDate, to),
      q.accountId ? eq(cashTransactions.accountId, q.accountId) : undefined,
    );
    const [byCategory, perAccount, accounts] = await Promise.all([
      db
        .select({
          categoryId: cashTransactions.categoryId,
          categoryName: cashCategories.name,
          systemKey: cashCategories.systemKey,
          in: sumNum(effectiveIn),
          out: sumNum(effectiveOut),
        })
        .from(cashTransactions)
        .leftJoin(cashCategories, eq(cashCategories.id, cashTransactions.categoryId))
        .where(inPeriod)
        .groupBy(cashTransactions.categoryId, cashCategories.name, cashCategories.systemKey)
        .orderBy(asc(cashCategories.name)),
      db
        .select({
          accountId: cashTransactions.accountId,
          in: sumNum(effectiveIn),
          out: sumNum(effectiveOut),
          transferIn: sumNum(sql`case when ${cashTransactions.transferGroupId} is not null then ${effectiveIn} else 0 end`),
          transferOut: sumNum(sql`case when ${cashTransactions.transferGroupId} is not null then ${effectiveOut} else 0 end`),
        })
        .from(cashTransactions)
        .where(inPeriod)
        .groupBy(cashTransactions.accountId),
      db
        .select({ id: cashAccounts.id, name: cashAccounts.name, type: cashAccounts.type, active: cashAccounts.active })
        .from(cashAccounts)
        .where(q.accountId ? eq(cashAccounts.id, q.accountId) : undefined)
        .orderBy(asc(cashAccounts.name)),
    ]);
    if (q.accountId && !accounts.length) throw new HTTPException(404, { message: "Akun kas tidak ditemukan" });
    const flows = new Map(perAccount.map((p) => [p.accountId, p]));
    const byAccount = await Promise.all(
      accounts.map(async (a) => {
        const opening = await balanceAt(a.id, { before: from });
        const f = flows.get(a.id);
        const inAmt = f?.in ?? 0;
        const outAmt = f?.out ?? 0;
        return { accountId: a.id, name: a.name, type: a.type, active: a.active, opening, in: inAmt, out: outAmt, closing: opening + inAmt - outAmt };
      }),
    );
    const sum = (k: "opening" | "in" | "out" | "closing") => byAccount.reduce((s, a) => s + a[k], 0);
    return c.json({
      period: { from, to },
      byCategory: byCategory.map((r) => ({ ...r, categoryName: r.categoryName ?? "Tanpa kategori", net: r.in - r.out })),
      byAccount,
      totals: {
        opening: sum("opening"),
        // Gabungan semua akun: transfer antar akun hanya memindahkan uang, jadi tidak dihitung sebagai
        // masuk/keluar (sama seperti ringkasan). Pada filter satu akun, transfer adalah mutasi nyata akun itu.
        in: sum("in") - (q.accountId ? 0 : perAccount.reduce((s, p) => s + p.transferIn, 0)),
        out: sum("out") - (q.accountId ? 0 : perAccount.reduce((s, p) => s + p.transferOut, 0)),
        closing: sum("closing"),
      },
    });
  })

  .get("/profit-loss", canManageFinance, v("query", periodSchema), async (c) => {
    const { from, to } = resolvePeriod(c.req.valid("query"));
    const [cats, deductions] = await Promise.all([
      db
        .select({
          categoryId: cashTransactions.categoryId,
          categoryName: cashCategories.name,
          direction: cashCategories.direction,
          systemKey: cashCategories.systemKey,
          // Σ masuk − Σ keluar: baris koreksi otomatis saling meniadakan
          net: sumNum(sql`case when ${cashTransactions.direction} = 'in' then ${cashTransactions.amount} else -${cashTransactions.amount} end`),
        })
        .from(cashTransactions)
        .leftJoin(cashCategories, eq(cashCategories.id, cashTransactions.categoryId))
        .where(
          and(
            gte(cashTransactions.txDate, from),
            lte(cashTransactions.txDate, to),
            sql`coalesce(${cashCategories.excludeFromPnl}, false) = false`,
          ),
        )
        .groupBy(cashTransactions.categoryId, cashCategories.name, cashCategories.direction, cashCategories.systemKey),
      // Potongan kasbon dari fee: beban fee yang tidak lewat kas
      db
        .select({ type: commissions.type, amount: sumNum(sql`${advanceRepayments.amount}`) })
        .from(advanceRepayments)
        .innerJoin(commissions, eq(commissions.id, advanceRepayments.commissionId))
        .where(
          and(
            eq(advanceRepayments.method, "commission_deduction"),
            isNull(advanceRepayments.voidedAt),
            gte(advanceRepayments.repaymentDate, from),
            lte(advanceRepayments.repaymentDate, to),
          ),
        )
        .groupBy(commissions.type),
    ]);

    type Line = { categoryId: string | null; name: string; systemKey: string | null; amount: number; deduction?: number };
    const income: Line[] = [];
    const expenses: Line[] = [];
    for (const r of cats) {
      if (r.net === 0) continue;
      const line: Line = { categoryId: r.categoryId, name: r.categoryName ?? "Tanpa kategori", systemKey: r.systemKey, amount: 0 };
      const isIncome = r.direction === "in" || ((r.direction === "both" || r.direction === null) && r.net > 0);
      if (isIncome) income.push({ ...line, amount: r.net });
      else expenses.push({ ...line, amount: -r.net });
    }
    // Tambahkan potongan kasbon ke beban fee sesuai jenisnya
    for (const d of deductions) {
      if (d.amount === 0) continue;
      const key = COMMISSION_CATEGORY[d.type as CommissionType];
      const existing = expenses.find((e) => e.systemKey === key);
      if (existing) {
        existing.amount += d.amount;
        existing.deduction = (existing.deduction ?? 0) + d.amount;
      } else {
        const [cat] = await db.select({ id: cashCategories.id }).from(cashCategories).where(eq(cashCategories.systemKey, key));
        expenses.push({ categoryId: cat?.id ?? null, name: SYSTEM_CASH_CATEGORIES[key].name, systemKey: key, amount: d.amount, deduction: d.amount });
      }
    }
    const byAmount = (a: Line, b: Line) => b.amount - a.amount;
    income.sort((a, b) => (a.systemKey === "customer_payment" ? -1 : b.systemKey === "customer_payment" ? 1 : byAmount(a, b)));
    expenses.sort(byAmount);
    const totalIncome = income.reduce((s, l) => s + l.amount, 0);
    const totalExpense = expenses.reduce((s, l) => s + l.amount, 0);
    return c.json({
      period: { from, to },
      customerPayments: income.find((l) => l.systemKey === "customer_payment")?.amount ?? 0,
      income,
      expenses,
      totalIncome,
      totalExpense,
      netProfit: totalIncome - totalExpense,
    });
  })

  .get("/statement", canReadFinance, v("query", StatementQuery), async (c) => {
    const q = c.req.valid("query");
    const { from, to } = resolvePeriod(q);
    const [account] = await db.select().from(cashAccounts).where(eq(cashAccounts.id, q.accountId));
    if (!account) throw new HTTPException(404, { message: "Akun kas tidak ditemukan" });
    const [opening, ledger] = await Promise.all([
      balanceAt(account.id, { before: from }),
      queryLedger({ accountId: account.id, from, to }, { sort: "asc", limit: STATEMENT_LIMIT, offset: 0 }),
    ]);
    return c.json({
      period: { from, to },
      account: { id: account.id, name: account.name, type: account.type, accountNumber: account.accountNumber, holderName: account.holderName },
      openingBalance: opening,
      totalIn: ledger.totalIn,
      totalOut: ledger.totalOut,
      closingBalance: opening + ledger.totalIn - ledger.totalOut,
      truncated: ledger.total > STATEMENT_LIMIT,
      rows: ledger.rows,
    });
  })

  /**
   * Setoran kasir per kasir: tunai diterima (pembayaran metode tunai yang tidak dibatalkan) vs
   * yang sudah masuk akun kas — langsung saat pembayaran dicatat (baris kas refType "payment")
   * atau lewat setoran kasir (refType "cashier_deposit"). Selisih = tunai yang masih dipegang kasir.
   */
  .get("/cashier-deposits", canReadFinance, v("query", periodSchema), async (c) => {
    const { from, to } = resolvePeriod(c.req.valid("query"));
    const paidDate = sql`(${payments.paidAt} at time zone 'Asia/Jakarta')::date`;
    const [collected, deposits] = await Promise.all([
      db
        .select({
          staffId: payments.cashierStaffId,
          label: sql<string>`coalesce(${staff.name}, ${payments.cashierLabel}, 'Tanpa kasir')`,
          count: sql<number>`count(*)::int`,
          collected: sumNum(sql`${payments.amount}`),
          posted: sumNum(
            sql`coalesce((select sum(case when t.direction = 'in' then t.amount else -t.amount end) from ${cashTransactions} t
              where t.ref_type = 'payment' and t.ref_id = ${payments.id}), 0)`,
          ),
        })
        .from(payments)
        .leftJoin(staff, eq(staff.id, payments.cashierStaffId))
        .where(and(eq(payments.method, "cash"), isNull(payments.voidedAt), sql`${paidDate} between ${from} and ${to}`))
        .groupBy(payments.cashierStaffId, sql`coalesce(${staff.name}, ${payments.cashierLabel}, 'Tanpa kasir')`),
      db
        .select({ staffId: cashTransactions.staffId, label: staff.name, deposited: sumNum(sql`${effectiveIn} - ${effectiveOut}`) })
        .from(cashTransactions)
        .leftJoin(staff, eq(staff.id, cashTransactions.staffId))
        .where(and(eq(cashTransactions.refType, "cashier_deposit"), gte(cashTransactions.txDate, from), lte(cashTransactions.txDate, to)))
        .groupBy(cashTransactions.staffId, staff.name),
    ]);

    const rows = new Map<string, { staffId: string | null; name: string; payments: number; collected: number; posted: number; deposited: number }>();
    const keyOf = (staffId: string | null, label: string | null) => staffId ?? `label:${label ?? ""}`;
    for (const r of collected) {
      const key = keyOf(r.staffId, r.label);
      const cur = rows.get(key) ?? { staffId: r.staffId, name: r.label, payments: 0, collected: 0, posted: 0, deposited: 0 };
      cur.payments += r.count;
      cur.collected += r.collected;
      cur.posted += r.posted;
      rows.set(key, cur);
    }
    for (const d of deposits) {
      const key = keyOf(d.staffId, d.label);
      const cur = rows.get(key) ?? { staffId: d.staffId, name: d.label ?? "Tanpa kasir", payments: 0, collected: 0, posted: 0, deposited: 0 };
      cur.deposited += d.deposited;
      rows.set(key, cur);
    }
    const list = [...rows.values()]
      .map((r) => ({ ...r, outstanding: r.collected - r.posted - r.deposited }))
      .sort((a, b) => a.name.localeCompare(b.name, "id"));
    const sum = (k: "collected" | "posted" | "deposited" | "outstanding") => list.reduce((s, r) => s + r[k], 0);
    return c.json({
      period: { from, to },
      rows: list,
      totals: { collected: sum("collected"), posted: sum("posted"), deposited: sum("deposited"), outstanding: sum("outstanding") },
    });
  });
