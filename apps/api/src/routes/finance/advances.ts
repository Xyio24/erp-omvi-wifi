/**
 * Kasbon pegawai: beri kasbon (kas keluar, kategori "Kasbon"), pengembalian tunai (kas masuk,
 * kategori "Pengembalian Kasbon") atau potong fee (lewat pembayaran fee), batalkan kasbon,
 * batalkan pengembalian, dan sisa kasbon per pegawai. Hanya admin (owner & super_admin selalu boleh).
 *
 * Kasbon & pengembaliannya tidak dihitung di laba rugi (piutang pegawai, bukan biaya).
 * Baris kas hasil migrasi bisa "ditautkan" (transactionId) alih-alih membuat baris baru.
 */
import { ADVANCE_STATUSES, advanceStatusFor } from "@omvi/core";
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type DbOrTx, type SQL } from "@omvi/db";
import { advanceRepayments, cashAccounts, cashTransactions, commissions, staff, staffAdvances } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../../db";
import { audit } from "../../lib/audit";
import { uuidParam, v } from "../../lib/validate";
import {
  claimTransaction,
  getActiveAccount,
  getTransactionForUpdate,
  postCashTransaction,
  reverseRows,
  systemCategoryId,
} from "../../services/cash-ledger";
import type { AuthedEnv } from "../../types";
import { amountSchema, canManageFinance, dateSchema, optText, pageSchema, reasonSchema, reqText, sumNum, today } from "./shared";

// ---------------------------------------------------------------------------
// Helper (juga dipakai pembayaran fee)
// ---------------------------------------------------------------------------

/** Σ pengembalian yang belum dibatalkan untuk satu kasbon (ekspresi SQL). */
const repaidSql = sql<number>`coalesce((select sum(r.amount) from ${advanceRepayments} r where r.advance_id = ${staffAdvances.id} and r.voided_at is null), 0)::float8`;

/** Kasbon terbuka seorang pegawai (tertua dulu), dikunci FOR UPDATE, beserta sisanya. */
export async function lockOpenAdvances(tx: DbOrTx, staffId: string): Promise<{ id: string; outstanding: number }[]> {
  const rows = await tx
    .select({ id: staffAdvances.id, amount: staffAdvances.amount })
    .from(staffAdvances)
    .where(and(eq(staffAdvances.staffId, staffId), eq(staffAdvances.status, "open")))
    .orderBy(asc(staffAdvances.advanceDate), asc(staffAdvances.createdAt), asc(staffAdvances.id))
    .for("update");
  if (!rows.length) return [];
  const repaid = await repaidByAdvance(tx, rows.map((r) => r.id));
  return rows.map((r) => ({ id: r.id, outstanding: r.amount - (repaid.get(r.id) ?? 0) }));
}

async function repaidByAdvance(tx: DbOrTx, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select({ advanceId: advanceRepayments.advanceId, total: sumNum(sql`${advanceRepayments.amount}`) })
    .from(advanceRepayments)
    .where(and(inArray(advanceRepayments.advanceId, ids), isNull(advanceRepayments.voidedAt)))
    .groupBy(advanceRepayments.advanceId);
  return new Map(rows.map((r) => [r.advanceId, r.total]));
}

/** Hitung ulang status open/settled dari pengembalian yang berlaku (kasbon batal tidak diubah). */
export async function refreshAdvanceStatuses(tx: DbOrTx, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const rows = await tx.select().from(staffAdvances).where(and(inArray(staffAdvances.id, ids), ne(staffAdvances.status, "cancelled")));
  const repaid = await repaidByAdvance(tx, ids);
  for (const r of rows) {
    const status = advanceStatusFor(r.amount, repaid.get(r.id) ?? 0);
    if (status !== r.status) await tx.update(staffAdvances).set({ status }).where(eq(staffAdvances.id, r.id));
  }
}

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const ListQuery = z.object({
  staffId: z.uuid().optional(),
  status: z.enum(ADVANCE_STATUSES).optional(),
  ...pageSchema,
});

/** Sumber uang: akun kas (baris baru dibuat) ATAU baris kas manual yang sudah ada (mis. hasil migrasi). */
const moneySource = {
  accountId: z.uuid().optional(),
  transactionId: z.uuid().optional(),
};
const oneSource = (s: { accountId?: string; transactionId?: string }) => Boolean(s.accountId) !== Boolean(s.transactionId);
const SOURCE_MESSAGE = { message: "Pilih akun kas, atau tautkan satu transaksi kas yang sudah ada", path: ["accountId"] };

const AdvanceInput = z
  .object({
    staffId: z.uuid("Pegawai wajib dipilih"),
    amount: amountSchema,
    advanceDate: dateSchema,
    description: reqText(500, "Keterangan wajib diisi"),
    ...moneySource,
  })
  .refine(oneSource, SOURCE_MESSAGE);

const RepaymentInput = z
  .object({
    amount: amountSchema,
    repaymentDate: dateSchema,
    notes: optText(500),
    ...moneySource,
  })
  .refine(oneSource, SOURCE_MESSAGE);

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

async function advanceDetail(id: string) {
  const [row] = await db
    .select({
      id: staffAdvances.id,
      staffId: staffAdvances.staffId,
      staffName: staff.name,
      amount: staffAdvances.amount,
      advanceDate: staffAdvances.advanceDate,
      description: staffAdvances.description,
      status: staffAdvances.status,
      cancelReason: staffAdvances.cancelReason,
      cashTransactionId: staffAdvances.cashTransactionId,
      accountName: cashAccounts.name,
      repaid: repaidSql,
      createdAt: staffAdvances.createdAt,
    })
    .from(staffAdvances)
    .innerJoin(staff, eq(staff.id, staffAdvances.staffId))
    .leftJoin(cashTransactions, eq(cashTransactions.id, staffAdvances.cashTransactionId))
    .leftJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
    .where(eq(staffAdvances.id, id));
  if (!row) throw new HTTPException(404, { message: "Kasbon tidak ditemukan" });
  const repayments = await db
    .select({
      id: advanceRepayments.id,
      amount: advanceRepayments.amount,
      repaymentDate: advanceRepayments.repaymentDate,
      method: advanceRepayments.method,
      cashTransactionId: advanceRepayments.cashTransactionId,
      accountName: cashAccounts.name,
      commissionId: advanceRepayments.commissionId,
      commissionType: commissions.type,
      payoutId: commissions.payoutId,
      notes: advanceRepayments.notes,
      voidedAt: advanceRepayments.voidedAt,
      voidReason: advanceRepayments.voidReason,
      createdAt: advanceRepayments.createdAt,
    })
    .from(advanceRepayments)
    .leftJoin(cashTransactions, eq(cashTransactions.id, advanceRepayments.cashTransactionId))
    .leftJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
    .leftJoin(commissions, eq(commissions.id, advanceRepayments.commissionId))
    .where(eq(advanceRepayments.advanceId, id))
    .orderBy(asc(advanceRepayments.repaymentDate), asc(advanceRepayments.createdAt));
  return { ...row, outstanding: row.status === "cancelled" ? 0 : row.amount - row.repaid, repayments };
}

export const advanceRoutes = new Hono<AuthedEnv>()
  .use(canManageFinance)

  .get("/", v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const conds: SQL[] = [];
    if (f.staffId) conds.push(eq(staffAdvances.staffId, f.staffId));
    if (f.status) conds.push(eq(staffAdvances.status, f.status));
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [agg]] = await Promise.all([
      db
        .select({
          id: staffAdvances.id,
          staffId: staffAdvances.staffId,
          staffName: staff.name,
          amount: staffAdvances.amount,
          advanceDate: staffAdvances.advanceDate,
          description: staffAdvances.description,
          status: staffAdvances.status,
          accountName: cashAccounts.name,
          repaid: repaidSql,
          createdAt: staffAdvances.createdAt,
        })
        .from(staffAdvances)
        .innerJoin(staff, eq(staff.id, staffAdvances.staffId))
        .leftJoin(cashTransactions, eq(cashTransactions.id, staffAdvances.cashTransactionId))
        .leftJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
        .where(where)
        .orderBy(desc(staffAdvances.advanceDate), desc(staffAdvances.createdAt))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ total: count() }).from(staffAdvances).where(where),
    ]);
    return c.json({
      rows: rows.map((r) => ({ ...r, outstanding: r.status === "cancelled" ? 0 : r.amount - r.repaid })),
      total: agg?.total ?? 0,
      page: f.page,
      pageSize: f.pageSize,
    });
  })

  /** Sisa kasbon per pegawai (hanya kasbon belum lunas). */
  .get("/outstanding", async (c) => {
    const rows = await db
      .select({
        staffId: staffAdvances.staffId,
        staffName: staff.name,
        count: count(),
        amount: sumNum(sql`${staffAdvances.amount}`),
        outstanding: sumNum(sql`${staffAdvances.amount} - ${repaidSql}`),
      })
      .from(staffAdvances)
      .innerJoin(staff, eq(staff.id, staffAdvances.staffId))
      .where(eq(staffAdvances.status, "open"))
      .groupBy(staffAdvances.staffId, staff.name)
      .orderBy(asc(staff.name));
    return c.json(rows);
  })

  .get("/:id", v("param", uuidParam), async (c) => c.json(await advanceDetail(c.req.valid("param").id)))

  .post("/", v("json", AdvanceInput), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const id = await db.transaction(async (tx) => {
      const [person] = await tx.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.id, input.staffId));
      if (!person) throw new HTTPException(404, { message: "Pegawai tidak ditemukan" });
      const advanceId = randomUUID();
      const categoryId = await systemCategoryId(tx, "advance");
      const cashTx = input.transactionId
        ? await claimTransaction(tx, input.transactionId, {
            direction: "out",
            amount: input.amount,
            refType: "staff_advance",
            refId: advanceId,
            categoryId,
            staffId: person.id,
          })
        : await postCashTransaction(tx, {
            accountId: (await getActiveAccount(tx, input.accountId!)).id,
            direction: "out",
            amount: input.amount,
            txDate: input.advanceDate,
            categoryId,
            description: `Kasbon ${person.name}: ${input.description}`.slice(0, 1000),
            refType: "staff_advance",
            refId: advanceId,
            staffId: person.id,
            createdBy: user.id,
          });
      const [created] = await tx
        .insert(staffAdvances)
        .values({
          id: advanceId,
          staffId: person.id,
          amount: input.amount,
          advanceDate: input.advanceDate,
          description: input.description,
          cashTransactionId: cashTx.id,
          createdBy: user.id,
        })
        .returning();
      await audit(c, tx, { action: "advance.create", entityType: "staff_advance", entityId: advanceId, after: { ...created, cashTx } });
      return advanceId;
    });
    return c.json(await advanceDetail(id), 201);
  })

  /** Pengembalian tunai/transfer (potong fee dilakukan lewat pembayaran fee). */
  .post("/:id/repayments", v("param", uuidParam), v("json", RepaymentInput), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const [adv] = await tx.select().from(staffAdvances).where(eq(staffAdvances.id, id)).for("update");
      if (!adv) throw new HTTPException(404, { message: "Kasbon tidak ditemukan" });
      if (adv.status !== "open") throw new HTTPException(409, { message: adv.status === "settled" ? "Kasbon sudah lunas" : "Kasbon sudah dibatalkan" });
      const outstanding = adv.amount - ((await repaidByAdvance(tx, [id])).get(id) ?? 0);
      if (input.amount > outstanding) {
        throw new HTTPException(400, { message: `Pengembalian melebihi sisa kasbon (sisa Rp${outstanding.toLocaleString("id-ID")})` });
      }
      const [person] = await tx.select({ name: staff.name }).from(staff).where(eq(staff.id, adv.staffId));
      const repaymentId = randomUUID();
      const categoryId = await systemCategoryId(tx, "advance_repayment");
      const cashTx = input.transactionId
        ? await claimTransaction(tx, input.transactionId, {
            direction: "in",
            amount: input.amount,
            refType: "advance_repayment",
            refId: repaymentId,
            categoryId,
            staffId: adv.staffId,
          })
        : await postCashTransaction(tx, {
            accountId: (await getActiveAccount(tx, input.accountId!)).id,
            direction: "in",
            amount: input.amount,
            txDate: input.repaymentDate,
            categoryId,
            description: `Pengembalian kasbon ${person?.name ?? ""}`.trim() + (input.notes ? `: ${input.notes}` : ""),
            refType: "advance_repayment",
            refId: repaymentId,
            staffId: adv.staffId,
            createdBy: user.id,
          });
      const [created] = await tx
        .insert(advanceRepayments)
        .values({
          id: repaymentId,
          advanceId: id,
          amount: input.amount,
          repaymentDate: input.repaymentDate,
          method: "cash",
          cashTransactionId: cashTx.id,
          notes: input.notes ?? null,
          createdBy: user.id,
        })
        .returning();
      await refreshAdvanceStatuses(tx, [id]);
      await audit(c, tx, { action: "advance.repay", entityType: "staff_advance", entityId: id, after: { repayment: created, cashTx } });
    });
    return c.json(await advanceDetail(id), 201);
  })

  /** Batalkan kasbon yang belum punya pengembalian: baris kasnya dibalik. */
  .post("/:id/cancel", v("param", uuidParam), v("json", reasonSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const [adv] = await tx.select().from(staffAdvances).where(eq(staffAdvances.id, id)).for("update");
      if (!adv) throw new HTTPException(404, { message: "Kasbon tidak ditemukan" });
      if (adv.status === "cancelled") throw new HTTPException(409, { message: "Kasbon sudah dibatalkan" });
      const [{ n } = { n: 0 }] = await tx
        .select({ n: count() })
        .from(advanceRepayments)
        .where(and(eq(advanceRepayments.advanceId, id), isNull(advanceRepayments.voidedAt)));
      if (n > 0) throw new HTTPException(409, { message: "Kasbon sudah punya pengembalian; batalkan pengembaliannya dulu" });
      const reversals = adv.cashTransactionId
        ? await reverseRows(tx, [await getTransactionForUpdate(tx, adv.cashTransactionId)], { reason, txDate: today(), createdBy: user.id })
        : [];
      await tx.update(staffAdvances).set({ status: "cancelled", cancelReason: reason }).where(eq(staffAdvances.id, id));
      await audit(c, tx, { action: "advance.cancel", entityType: "staff_advance", entityId: id, before: adv, after: { reason, reversals } });
    });
    return c.json(await advanceDetail(id));
  })

  /** Batalkan pengembalian tunai: baris kasnya dibalik, kasbon kembali terbuka. */
  .post("/repayments/:id/void", v("param", uuidParam), v("json", reasonSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const user = c.get("user");
    const advanceId = await db.transaction(async (tx) => {
      const [rep] = await tx.select().from(advanceRepayments).where(eq(advanceRepayments.id, id)).for("update");
      if (!rep) throw new HTTPException(404, { message: "Pengembalian kasbon tidak ditemukan" });
      if (rep.voidedAt) throw new HTTPException(409, { message: "Pengembalian ini sudah dibatalkan" });
      if (rep.method !== "cash") {
        throw new HTTPException(409, { message: "Potongan fee dibatalkan lewat Batalkan pembayaran di tab Fee & Cashback" });
      }
      await tx.select({ id: staffAdvances.id }).from(staffAdvances).where(eq(staffAdvances.id, rep.advanceId)).for("update");
      const reversals = await reverseRows(tx, [await getTransactionForUpdate(tx, rep.cashTransactionId!)], {
        reason,
        txDate: today(),
        createdBy: user.id,
      });
      await tx.update(advanceRepayments).set({ voidedAt: new Date(), voidReason: reason }).where(eq(advanceRepayments.id, id));
      await refreshAdvanceStatuses(tx, [rep.advanceId]);
      await audit(c, tx, { action: "advance.repayment.void", entityType: "staff_advance", entityId: rep.advanceId, before: rep, after: { reason, reversals } });
      return rep.advanceId;
    });
    return c.json(await advanceDetail(advanceId));
  });
