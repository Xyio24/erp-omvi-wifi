/**
 * Fee & cashback: daftar, catat manual, bayar (satu atau banyak sekaligus, bisa potong kasbon),
 * batalkan pembayaran, batalkan fee. Hanya admin (owner & super_admin selalu boleh).
 *
 * Pembayaran: per jenis fee dibuat SATU baris kas keluar (kategori sesuai jenis, refType
 * "commission_payout", refId = payoutId) sebesar fee − potongan kasbon; fee ditandai paid dengan
 * paidTransactionId. Potongan kasbon dicatat di advance_repayments (metode commission_deduction).
 */
import {
  allocateDeduction,
  COMMISSION_CATEGORY,
  COMMISSION_STATUSES,
  COMMISSION_TYPE_LABELS,
  COMMISSION_TYPES,
  DeductionError,
  deductionPerCommission,
  type CommissionType,
} from "@omvi/core";
import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from "@omvi/db";
import {
  advanceRepayments,
  cashAccounts,
  cashTransactions,
  commissions,
  customers,
  staff,
  staffAdvances,
  workOrders,
} from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../../db";
import { audit } from "../../lib/audit";
import { uuidParam, v } from "../../lib/validate";
import { getActiveAccount, postCashTransaction, reverseRows, systemCategoryId } from "../../services/cash-ledger";
import type { AuthedEnv } from "../../types";
import { lockOpenAdvances, refreshAdvanceStatuses } from "./advances";
import { amountSchema, canManageFinance, dateSchema, optText, pageSchema, reasonSchema, sumNum, today } from "./shared";

const ListQuery = z.object({
  status: z.enum(COMMISSION_STATUSES).optional(),
  type: z.enum(COMMISSION_TYPES).optional(),
  staffId: z.uuid().optional(),
  customerId: z.uuid().optional(),
  payoutId: z.uuid().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  ...pageSchema,
});

const CommissionInput = z
  .object({
    type: z.enum(COMMISSION_TYPES, "Jenis fee tidak dikenal"),
    staffId: z.uuid().nullish(),
    customerId: z.uuid().nullish(),
    workOrderId: z.uuid().nullish(),
    amount: amountSchema,
    notes: optText(500),
  })
  .refine((c) => c.type === "cashback" || Boolean(c.staffId), { message: "Pegawai penerima wajib dipilih", path: ["staffId"] })
  .refine((c) => c.type !== "cashback" || Boolean(c.customerId), { message: "Pelanggan penerima cashback wajib dipilih", path: ["customerId"] });

const PayInput = z.object({
  commissionIds: z.array(z.uuid()).min(1, "Pilih minimal satu fee").max(200),
  accountId: z.uuid("Akun kas wajib dipilih"),
  txDate: dateSchema,
  /** Potongan kasbon pegawai penerima (0 = tanpa potongan). */
  deductAmount: z.number().int().min(0).default(0),
  description: optText(500),
});

const payoutParam = z.object({ payoutId: z.uuid("ID pembayaran tidak valid") });

/** Penerima: pegawai, atau pelanggan untuk cashback tanpa pegawai. */
const recipientKey = (c: { staffId: string | null; customerId: string | null }) =>
  c.staffId ? `staff:${c.staffId}` : `customer:${c.customerId ?? "-"}`;

export const commissionRoutes = new Hono<AuthedEnv>()
  .use(canManageFinance)

  .get("/", v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const conds: SQL[] = [];
    if (f.status) conds.push(eq(commissions.status, f.status));
    if (f.type) conds.push(eq(commissions.type, f.type));
    if (f.staffId) conds.push(eq(commissions.staffId, f.staffId));
    if (f.customerId) conds.push(eq(commissions.customerId, f.customerId));
    if (f.payoutId) conds.push(eq(commissions.payoutId, f.payoutId));
    if (f.from) conds.push(sql`(${commissions.createdAt} at time zone 'Asia/Jakarta')::date >= ${f.from}`);
    if (f.to) conds.push(sql`(${commissions.createdAt} at time zone 'Asia/Jakarta')::date <= ${f.to}`);
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [agg]] = await Promise.all([
      db
        .select({
          id: commissions.id,
          type: commissions.type,
          status: commissions.status,
          amount: commissions.amount,
          deductedAmount: commissions.deductedAmount,
          staffId: commissions.staffId,
          staffName: staff.name,
          customerId: commissions.customerId,
          customerCode: customers.code,
          customerName: customers.name,
          workOrderId: commissions.workOrderId,
          workOrderCode: workOrders.code,
          payoutId: commissions.payoutId,
          paidDate: commissions.paidDate,
          paidTransactionId: commissions.paidTransactionId,
          paidAccountName: cashAccounts.name,
          notes: commissions.notes,
          cancelReason: commissions.cancelReason,
          createdAt: commissions.createdAt,
        })
        .from(commissions)
        .leftJoin(staff, eq(staff.id, commissions.staffId))
        .leftJoin(customers, eq(customers.id, commissions.customerId))
        .leftJoin(workOrders, eq(workOrders.id, commissions.workOrderId))
        .leftJoin(cashTransactions, eq(cashTransactions.id, commissions.paidTransactionId))
        .leftJoin(cashAccounts, eq(cashAccounts.id, cashTransactions.accountId))
        .where(where)
        .orderBy(desc(commissions.createdAt), desc(commissions.id))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db.select({ total: count(), amount: sumNum(sql`${commissions.amount}`) }).from(commissions).where(where),
    ]);
    return c.json({ rows, total: agg?.total ?? 0, totalAmount: agg?.amount ?? 0, page: f.page, pageSize: f.pageSize });
  })

  /** Ringkasan fee belum dibayar per penerima + sisa kasbon (untuk dialog bayar). */
  .get("/due", async (c) => {
    const rows = await db
      .select({
        staffId: commissions.staffId,
        staffName: staff.name,
        customerId: sql<string | null>`case when ${commissions.staffId} is null then ${commissions.customerId} end`,
        customerName: sql<string | null>`max(case when ${commissions.staffId} is null then ${customers.name} end)`,
        count: count(),
        total: sumNum(sql`${commissions.amount}`),
        advanceOutstanding: sql<number>`coalesce((
          select sum(a.amount - coalesce((select sum(r.amount) from ${advanceRepayments} r where r.advance_id = a.id and r.voided_at is null), 0))
          from ${staffAdvances} a where a.staff_id = ${commissions.staffId} and a.status = 'open'
        ), 0)::float8`,
      })
      .from(commissions)
      .leftJoin(staff, eq(staff.id, commissions.staffId))
      .leftJoin(customers, eq(customers.id, commissions.customerId))
      .where(eq(commissions.status, "accrued"))
      .groupBy(commissions.staffId, staff.name, sql`case when ${commissions.staffId} is null then ${commissions.customerId} end`)
      .orderBy(asc(staff.name));
    return c.json(rows);
  })

  /** Catat fee/cashback manual (mis. fee lama yang belum dibayar). */
  .post("/", v("json", CommissionInput), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(commissions)
        .values({ ...input, staffId: input.staffId ?? null, createdBy: user.id })
        .returning();
      await audit(c, tx, { action: "commission.create", entityType: "commission", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })

  /** Bayar satu atau banyak fee milik SATU penerima sekaligus. */
  .post("/pay", v("json", PayInput), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const ids = [...new Set(input.commissionIds)];
    const result = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(commissions)
        .where(inArray(commissions.id, ids))
        .orderBy(asc(commissions.createdAt), asc(commissions.id))
        .for("update");
      if (rows.length !== ids.length) throw new HTTPException(404, { message: "Sebagian fee tidak ditemukan" });
      if (rows.some((r) => r.status !== "accrued")) throw new HTTPException(409, { message: "Sebagian fee sudah dibayar atau dibatalkan" });
      const keys = new Set(rows.map(recipientKey));
      if (keys.size > 1) throw new HTTPException(400, { message: "Bayar fee untuk satu penerima per kali" });
      const first = rows[0]!;
      const account = await getActiveAccount(tx, input.accountId);

      // Potongan kasbon: kasbon tertua dulu
      let deductions = new Map<string, number>();
      let allocations: ReturnType<typeof allocateDeduction> = [];
      if (input.deductAmount > 0) {
        if (!first.staffId) throw new HTTPException(400, { message: "Potongan kasbon hanya untuk fee pegawai" });
        const open = await lockOpenAdvances(tx, first.staffId);
        try {
          allocations = allocateDeduction(input.deductAmount, rows, open);
        } catch (e) {
          if (e instanceof DeductionError) throw new HTTPException(400, { message: e.message });
          throw e;
        }
        deductions = deductionPerCommission(allocations);
      }

      const [recipient] = first.staffId
        ? await tx.select({ name: staff.name }).from(staff).where(eq(staff.id, first.staffId))
        : await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, first.customerId!));
      const payoutId = randomUUID();
      const byType = new Map<CommissionType, typeof rows>();
      for (const r of rows) byType.set(r.type, [...(byType.get(r.type) ?? []), r]);

      const transactions = [];
      const txByType = new Map<CommissionType, string | null>();
      for (const [type, list] of byType) {
        const net = list.reduce((s, r) => s + r.amount - (deductions.get(r.id) ?? 0), 0);
        if (net <= 0) {
          txByType.set(type, null);
          continue;
        }
        const customerIds = new Set(list.map((r) => r.customerId));
        const created = await postCashTransaction(tx, {
          accountId: account.id,
          direction: "out",
          amount: net,
          txDate: input.txDate,
          categoryId: await systemCategoryId(tx, COMMISSION_CATEGORY[type]),
          description: input.description ?? `${COMMISSION_TYPE_LABELS[type]}: ${recipient?.name ?? "-"} (${list.length} item)`,
          refType: "commission_payout",
          refId: payoutId,
          staffId: first.staffId,
          customerId: customerIds.size === 1 ? first.customerId : null,
          createdBy: user.id,
        });
        transactions.push(created);
        txByType.set(type, created.id);
      }

      for (const r of rows) {
        await tx
          .update(commissions)
          .set({
            status: "paid",
            paidTransactionId: txByType.get(r.type) ?? null,
            payoutId,
            paidDate: input.txDate,
            deductedAmount: deductions.get(r.id) ?? 0,
          })
          .where(eq(commissions.id, r.id));
      }
      if (allocations.length) {
        await tx.insert(advanceRepayments).values(
          allocations.map((a) => ({
            advanceId: a.advanceId,
            amount: a.amount,
            repaymentDate: input.txDate,
            method: "commission_deduction" as const,
            commissionId: a.commissionId,
            notes: "Potong fee",
            createdBy: user.id,
          })),
        );
        await refreshAdvanceStatuses(tx, [...new Set(allocations.map((a) => a.advanceId))]);
      }

      const total = rows.reduce((s, r) => s + r.amount, 0);
      const summary = { payoutId, commissionIds: ids, total, deducted: input.deductAmount, paid: total - input.deductAmount };
      await audit(c, tx, { action: "commission.pay", entityType: "commission_payout", entityId: payoutId, after: { ...summary, transactions } });
      return { ...summary, transactions };
    });
    return c.json(result, 201);
  })

  /** Batalkan satu pembayaran: baris kas dibalik, potongan kasbon dibatalkan, fee kembali "belum dibayar". */
  .post("/payouts/:payoutId/void", v("param", payoutParam), v("json", reasonSchema), async (c) => {
    const { payoutId } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const user = c.get("user");
    const result = await db.transaction(async (tx) => {
      const rows = await tx.select().from(commissions).where(eq(commissions.payoutId, payoutId)).for("update");
      if (!rows.length) throw new HTTPException(404, { message: "Pembayaran fee tidak ditemukan" });

      const cashRows = await tx
        .select()
        .from(cashTransactions)
        .where(and(eq(cashTransactions.refType, "commission_payout"), eq(cashTransactions.refId, payoutId), isNull(cashTransactions.reversalOfId)))
        .for("update");
      const reversals = await reverseRows(tx, cashRows, { reason, txDate: today(), createdBy: user.id });

      const voided = await tx
        .update(advanceRepayments)
        .set({ voidedAt: new Date(), voidReason: `Pembayaran fee dibatalkan: ${reason}` })
        .where(and(inArray(advanceRepayments.commissionId, rows.map((r) => r.id)), isNull(advanceRepayments.voidedAt)))
        .returning({ advanceId: advanceRepayments.advanceId });
      await refreshAdvanceStatuses(tx, [...new Set(voided.map((v) => v.advanceId))]);

      await tx
        .update(commissions)
        .set({ status: "accrued", paidTransactionId: null, payoutId: null, paidDate: null, deductedAmount: 0 })
        .where(eq(commissions.payoutId, payoutId));
      await audit(c, tx, {
        action: "commission.payout.void",
        entityType: "commission_payout",
        entityId: payoutId,
        before: rows,
        after: { reason, reversals },
      });
      return { commissions: rows.length, reversals };
    });
    return c.json(result);
  })

  /** Batalkan fee yang belum dibayar. */
  .post("/:id/cancel", v("param", uuidParam), v("json", reasonSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(commissions).where(eq(commissions.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Fee tidak ditemukan" });
      if (before.status !== "accrued") {
        throw new HTTPException(409, {
          message: before.status === "paid" ? "Fee sudah dibayar; batalkan pembayarannya dulu" : "Fee sudah dibatalkan",
        });
      }
      const [updated] = await tx
        .update(commissions)
        .set({ status: "cancelled", cancelReason: reason })
        .where(eq(commissions.id, id))
        .returning();
      await audit(c, tx, { action: "commission.cancel", entityType: "commission", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  });

