/**
 * Buku kas: daftar mutasi per akun / gabungan dengan saldo berjalan, entri manual, ubah keterangan,
 * koreksi (baris pembalik), tanda "perlu dicek", transfer antar akun, setoran kasir, ringkasan.
 *
 * Nominal, akun & arah baris yang sudah tercatat tidak pernah diubah dan baris tidak pernah dihapus.
 * Baris milik modul lain (pembayaran pelanggan dari kasir, pembayaran fee, kasbon) hanya-baca di sini.
 */
import {
  CASH_DIRECTIONS,
  cashTransactionLock,
  categoryAllowsDirection,
  categoryAllowsManualEntry,
  monthKeyRange,
  monthRange,
} from "@omvi/core";
import { and, count, desc, eq, gte, inArray, isNotNull, lte, sql } from "@omvi/db";
import {
  advanceRepayments,
  cashAccounts,
  cashCategories,
  cashTransactions,
  commissions,
  payments,
  staff,
  staffAdvances,
} from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../../db";
import { audit } from "../../lib/audit";
import { uuidParam, v } from "../../lib/validate";
import { hasRole } from "../../middleware/auth";
import {
  getActiveAccount,
  getTransactionForUpdate,
  getUsableCategory,
  postCashTransaction,
  postTransfer,
  reverseFromCashBook,
  systemCategoryId,
} from "../../services/cash-ledger";
import type { AuthedEnv } from "../../types";
import { listAccounts } from "./accounts";
import { balanceAt, queryLedger } from "./ledger-query";
import {
  amountSchema,
  canEnterFinance,
  canManageFinance,
  canReadFinance,
  dateSchema,
  effectiveIn,
  effectiveOut,
  FINANCE_MANAGE_ROLES,
  optText,
  pageSchema,
  reasonSchema,
  reqText,
  sumNum,
  today,
} from "./shared";

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const boolFlag = z.enum(["0", "1"]).transform((s) => s === "1");

const ListQuery = z
  .object({
    accountId: z.uuid().optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    categoryId: z.union([z.uuid(), z.literal("none")]).optional(),
    direction: z.enum(CASH_DIRECTIONS).optional(),
    needsReview: boolFlag.optional(),
    staffId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    q: z.string().trim().max(100).optional(),
    sort: z.enum(["asc", "desc"]).default("desc"),
    ...pageSchema,
  })
  .refine((p) => !p.from || !p.to || p.from <= p.to, { message: "Tanggal awal harus sebelum tanggal akhir", path: ["to"] });

const EntryInput = z.object({
  accountId: z.uuid("Akun kas wajib dipilih"),
  direction: z.enum(CASH_DIRECTIONS, "Arah wajib dipilih (masuk/keluar)"),
  amount: amountSchema,
  txDate: dateSchema,
  categoryId: z.uuid("Kategori wajib dipilih"),
  description: reqText(500, "Keterangan wajib diisi"),
  counterparty: optText(120),
  staffId: z.uuid().nullish(),
  customerId: z.uuid().nullish(),
});

const EntryPatch = z
  .object({
    description: reqText(500, "Keterangan wajib diisi"),
    counterparty: optText(120),
    categoryId: z.uuid(),
    txDate: dateSchema,
    staffId: z.uuid().nullable(),
    customerId: z.uuid().nullable(),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, "Tidak ada perubahan");

const ReverseInput = reasonSchema.extend({ txDate: dateSchema.optional() });

const ReviewInput = z.object({
  ids: z.array(z.uuid()).min(1, "Pilih minimal satu transaksi").max(500),
  needsReview: z.boolean(),
});

const TransferInput = z.object({
  fromAccountId: z.uuid("Akun asal wajib dipilih"),
  toAccountId: z.uuid("Akun tujuan wajib dipilih"),
  amount: amountSchema,
  txDate: dateSchema,
  description: optText(500),
  counterparty: optText(120),
});

const TransferList = z.object({ from: dateSchema.optional(), to: dateSchema.optional(), ...pageSchema });

const DepositInput = z.object({
  cashierStaffId: z.uuid("Kasir wajib dipilih"),
  accountId: z.uuid("Akun kas wajib dipilih"),
  amount: amountSchema,
  txDate: dateSchema,
  description: optText(500),
});

const SummaryQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Format bulan YYYY-MM").optional() });

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/** Detail satu baris + info tautannya (pembayaran, komisi, kasbon) untuk dialog detail. */
async function transactionDetail(id: string) {
  const { rows } = await queryLedger({ ids: [id] }, { sort: "asc", limit: 1, offset: 0 });
  const row = rows[0];
  if (!row) throw new HTTPException(404, { message: "Transaksi kas tidak ditemukan" });

  let link: { type: string; label: string; customerId?: string | null } | null = null;
  if (row.refType === "payment" && row.refId) {
    const [p] = await db
      .select({ code: payments.code, customerId: payments.customerId, voidedAt: payments.voidedAt })
      .from(payments)
      .where(eq(payments.id, row.refId));
    if (p) link = { type: "payment", label: `Kuitansi ${p.code}${p.voidedAt ? " (dibatalkan)" : ""}`, customerId: p.customerId };
  } else if (row.refType === "commission_payout" && row.refId) {
    const [n] = await db.select({ n: count() }).from(commissions).where(eq(commissions.payoutId, row.refId));
    link = { type: "commission_payout", label: n?.n ? `Pembayaran ${n.n} fee/cashback` : "Pembayaran fee (sudah dibatalkan)" };
  } else if (row.refType === "staff_advance" && row.refId) {
    const [a] = await db.select({ status: staffAdvances.status }).from(staffAdvances).where(eq(staffAdvances.id, row.refId));
    if (a) link = { type: "staff_advance", label: `Kasbon ${row.staffName ?? ""}`.trim() };
  } else if (row.refType === "advance_repayment" && row.refId) {
    const [r] = await db.select({ voidedAt: advanceRepayments.voidedAt }).from(advanceRepayments).where(eq(advanceRepayments.id, row.refId));
    if (r) link = { type: "advance_repayment", label: `Pengembalian kasbon${r.voidedAt ? " (dibatalkan)" : ""}` };
  }

  const related = [row.reversalOfId, row.reversedById].filter((x): x is string => Boolean(x));
  const relatedRows = related.length ? (await queryLedger({ ids: related }, { sort: "asc", limit: 2, offset: 0 })).rows : [];
  return {
    ...row,
    link,
    original: relatedRows.find((r) => r.id === row.reversalOfId) ?? null,
    reversal: relatedRows.find((r) => r.id === row.reversedById) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const transactionRoutes = new Hono<AuthedEnv>()
  .get("/", canReadFinance, v("query", ListQuery), async (c) => {
    const { page, pageSize, sort, ...f } = c.req.valid("query");
    const result = await queryLedger(f, { sort, limit: pageSize, offset: (page - 1) * pageSize });
    // Saldo awal & akhir periode (tidak terpengaruh filter kategori/pencarian)
    const [openingBalance, closingBalance] = await Promise.all([
      balanceAt(f.accountId, f.from ? { before: f.from } : { before: "0001-01-01" }),
      balanceAt(f.accountId, f.to ? { through: f.to } : {}),
    ]);
    return c.json({ ...result, page, pageSize, openingBalance, closingBalance });
  })

  .get("/:id", canReadFinance, v("param", uuidParam), async (c) => c.json(await transactionDetail(c.req.valid("param").id)))

  /** Entri manual pemasukan/pengeluaran (admin & kasir). */
  .post("/", canEnterFinance, v("json", EntryInput), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const row = await db.transaction(async (tx) => {
      await getActiveAccount(tx, input.accountId);
      const cat = await getUsableCategory(tx, input.categoryId, input.direction);
      if (!categoryAllowsManualEntry(cat.systemKey)) {
        throw new HTTPException(400, { message: `Kategori "${cat.name}" hanya diisi otomatis oleh modulnya` });
      }
      const created = await postCashTransaction(tx, { ...input, createdBy: user.id });
      await audit(c, tx, { action: "cash.entry.create", entityType: "cash_transaction", entityId: created.id, after: created });
      return created;
    });
    return c.json(row, 201);
  })

  /** Ubah keterangan/klasifikasi (bukan nominal, akun, atau arah). */
  .patch("/:id", canManageFinance, v("param", uuidParam), v("json", EntryPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const before = await getTransactionForUpdate(tx, id);
      const lock = cashTransactionLock(before);
      if (!lock.canEditText) throw new HTTPException(409, { message: lock.reason ?? "Transaksi ini tidak bisa diubah" });
      const classification = ["categoryId", "txDate", "staffId", "customerId"].some((k) => k in input);
      if (classification && !lock.canEditClassification) {
        throw new HTTPException(409, {
          message: lock.reason ?? "Kategori, tanggal, pegawai & pelanggan hanya bisa diubah pada entri manual biasa",
        });
      }
      if (input.categoryId && input.categoryId !== before.categoryId) {
        const [cat] = await tx.select().from(cashCategories).where(eq(cashCategories.id, input.categoryId));
        if (!cat) throw new HTTPException(404, { message: "Kategori tidak ditemukan" });
        if (!categoryAllowsDirection(cat.direction, before.direction)) {
          throw new HTTPException(400, { message: `Kategori "${cat.name}" tidak cocok dengan arah transaksi` });
        }
        if (!categoryAllowsManualEntry(cat.systemKey)) {
          throw new HTTPException(400, { message: `Kategori "${cat.name}" hanya diisi otomatis oleh modulnya` });
        }
      }
      const [updated] = await tx.update(cashTransactions).set(input).where(eq(cashTransactions.id, id)).returning();
      await audit(c, tx, { action: "cash.entry.update", entityType: "cash_transaction", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })

  /** Koreksi: baris pembalik (transfer: kedua kakinya). */
  .post("/:id/reverse", canManageFinance, v("param", uuidParam), v("json", ReverseInput), async (c) => {
    const { id } = c.req.valid("param");
    const { reason, txDate } = c.req.valid("json");
    const user = c.get("user");
    const result = await db.transaction(async (tx) => {
      const r = await reverseFromCashBook(tx, id, { reason, txDate: txDate ?? today(), createdBy: user.id });
      for (const rev of r.reversals) {
        await audit(c, tx, { action: "cash.entry.reverse", entityType: "cash_transaction", entityId: rev.reversalOfId, after: { reason, reversal: rev } });
      }
      return r;
    });
    return c.json({ reversals: result.reversals }, 201);
  })

  /** Tandai / hapus tanda "perlu dicek" (mis. baris hasil migrasi). Tidak mengubah uang. */
  .post("/review", canManageFinance, v("json", ReviewInput), async (c) => {
    const { ids, needsReview } = c.req.valid("json");
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(cashTransactions)
        .set({ needsReview })
        .where(inArray(cashTransactions.id, ids))
        .returning({ id: cashTransactions.id });
      await audit(c, tx, {
        action: needsReview ? "cash.review.mark" : "cash.review.clear",
        entityType: "cash_transaction",
        entityId: rows.length === 1 ? rows[0]!.id : null,
        after: { ids: rows.map((r) => r.id), needsReview },
      });
      return rows.length;
    });
    return c.json({ updated });
  });

export const transferRoutes = new Hono<AuthedEnv>()
  .get("/", canReadFinance, v("query", TransferList), async (c) => {
    const { from, to, page, pageSize } = c.req.valid("query");
    const conds = [isNotNull(cashTransactions.transferGroupId), eq(cashTransactions.direction, "out")];
    if (from) conds.push(gte(cashTransactions.txDate, from));
    if (to) conds.push(lte(cashTransactions.txDate, to));
    const where = and(...conds);
    const [rows, [agg]] = await Promise.all([
      db
        .select({
          transferGroupId: cashTransactions.transferGroupId,
          outId: cashTransactions.id,
          txDate: cashTransactions.txDate,
          amount: cashTransactions.amount,
          description: cashTransactions.description,
          counterparty: cashTransactions.counterparty,
          fromAccountId: cashTransactions.accountId,
          fromAccountName: cashAccounts.name,
          toAccountId: sql<string | null>`(select t2.account_id from ${cashTransactions} t2 where t2.transfer_group_id = ${cashTransactions.transferGroupId} and t2.direction = 'in' limit 1)`,
          toAccountName: sql<string | null>`(select a2.name from ${cashTransactions} t2 join ${cashAccounts} a2 on a2.id = t2.account_id
            where t2.transfer_group_id = ${cashTransactions.transferGroupId} and t2.direction = 'in' limit 1)`,
          reversalOfId: cashTransactions.reversalOfId,
          reversedById: sql<string | null>`(select r.id from ${cashTransactions} r where r.reversal_of_id = ${cashTransactions.id})`,
          createdAt: cashTransactions.createdAt,
        })
        .from(cashTransactions)
        .innerJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
        .where(where)
        .orderBy(desc(cashTransactions.txDate), desc(cashTransactions.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      db.select({ total: count() }).from(cashTransactions).where(where),
    ]);
    return c.json({ rows, total: agg?.total ?? 0, page, pageSize });
  })

  /** Transfer antar akun: dua baris atomik dengan transferGroupId sama (admin & kasir). */
  .post("/", canEnterFinance, v("json", TransferInput), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const result = await db.transaction(async (tx) => {
      const [fromName] = await tx.select({ name: cashAccounts.name }).from(cashAccounts).where(eq(cashAccounts.id, input.fromAccountId));
      const [toName] = await tx.select({ name: cashAccounts.name }).from(cashAccounts).where(eq(cashAccounts.id, input.toAccountId));
      const r = await postTransfer(tx, {
        ...input,
        description: input.description ?? `Transfer ${fromName?.name ?? "?"} → ${toName?.name ?? "?"}`,
        createdBy: user.id,
      });
      await audit(c, tx, {
        action: "cash.transfer.create",
        entityType: "cash_transfer",
        entityId: r.transferGroupId,
        after: { out: r.out, in: r.in },
      });
      return r;
    });
    return c.json({ transferGroupId: result.transferGroupId, out: result.out, in: result.in }, 201);
  });

/**
 * Setoran kasir: uang tunai pembayaran pelanggan yang dipegang kasir/teknisi (pembayaran tercatat
 * tanpa akun kas) disetorkan ke akun kas. Masuk ke kategori "Pembayaran Pelanggan" dengan
 * refType "cashier_deposit" & staffId = kasir; dibandingkan di laporan setoran kasir.
 */
export const depositRoutes = new Hono<AuthedEnv>().post("/", canEnterFinance, v("json", DepositInput), async (c) => {
  const input = c.req.valid("json");
  const user = c.get("user");
  const row = await db.transaction(async (tx) => {
    await getActiveAccount(tx, input.accountId);
    const [cashier] = await tx.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.id, input.cashierStaffId));
    if (!cashier) throw new HTTPException(404, { message: "Kasir tidak ditemukan" });
    const created = await postCashTransaction(tx, {
      accountId: input.accountId,
      direction: "in",
      amount: input.amount,
      txDate: input.txDate,
      categoryId: await systemCategoryId(tx, "customer_payment"),
      description: input.description ?? `Setoran kasir ${cashier.name}`,
      refType: "cashier_deposit",
      staffId: cashier.id,
      createdBy: user.id,
    });
    await audit(c, tx, { action: "cash.deposit.create", entityType: "cash_transaction", entityId: created.id, after: created });
    return created;
  });
  return c.json(row, 201);
});

/** Ringkasan: saldo per akun + masuk/keluar bulan ini (Asia/Jakarta). */
export const summaryRoutes = new Hono<AuthedEnv>().get("/", canReadFinance, v("query", SummaryQuery), async (c) => {
  const { month } = c.req.valid("query");
  const { from, to } = month ? monthKeyRange(month) : monthRange(today());
  const user = c.get("user");
  const isManager = hasRole(user, FINANCE_MANAGE_ROLES);

  const [accounts, perAccount, [review]] = await Promise.all([
    listAccounts(),
    db
      .select({
        accountId: cashTransactions.accountId,
        in: sumNum(effectiveIn),
        out: sumNum(effectiveOut),
        transferIn: sumNum(sql`case when ${cashTransactions.transferGroupId} is not null then ${effectiveIn} else 0 end`),
        transferOut: sumNum(sql`case when ${cashTransactions.transferGroupId} is not null then ${effectiveOut} else 0 end`),
      })
      .from(cashTransactions)
      .where(and(gte(cashTransactions.txDate, from), lte(cashTransactions.txDate, to)))
      .groupBy(cashTransactions.accountId),
    db.select({ n: count() }).from(cashTransactions).where(eq(cashTransactions.needsReview, true)),
  ]);
  const byAccount = new Map(perAccount.map((p) => [p.accountId, p]));
  const rows = accounts.map((a) => ({
    ...a,
    monthIn: byAccount.get(a.id)?.in ?? 0,
    monthOut: byAccount.get(a.id)?.out ?? 0,
  }));
  // Total gabungan tanpa transfer antar akun (uang hanya pindah tempat)
  const totals = {
    balance: rows.reduce((s, a) => s + a.balance, 0),
    monthIn: perAccount.reduce((s, p) => s + p.in - p.transferIn, 0),
    monthOut: perAccount.reduce((s, p) => s + p.out - p.transferOut, 0),
  };

  let commissionsDue = null;
  let advancesOpen = null;
  if (isManager) {
    const [[cm], [adv]] = await Promise.all([
      db.select({ n: count(), total: sumNum(sql`${commissions.amount}`) }).from(commissions).where(eq(commissions.status, "accrued")),
      db
        .select({
          n: count(),
          total: sumNum(
            sql`${staffAdvances.amount} - coalesce((select sum(r.amount) from ${advanceRepayments} r where r.advance_id = ${staffAdvances.id} and r.voided_at is null), 0)`,
          ),
        })
        .from(staffAdvances)
        .where(eq(staffAdvances.status, "open")),
    ]);
    commissionsDue = { count: cm?.n ?? 0, total: cm?.total ?? 0 };
    advancesOpen = { count: adv?.n ?? 0, total: adv?.total ?? 0 };
  }

  return c.json({
    period: { from, to },
    accounts: rows,
    totals,
    needsReviewCount: review?.n ?? 0,
    commissionsDue,
    advancesOpen,
  });
});
