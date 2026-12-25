/** Akun kas (Kas Tunai, rekening bank, e-wallet) beserta saldonya dari view cash_account_balances. */
import { CASH_ACCOUNT_TYPES, MAX_CASH_AMOUNT } from "@omvi/core";
import { asc, count, eq, sql } from "@omvi/db";
import { cashAccounts, cashTransactions, payments } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../../db";
import { audit } from "../../lib/audit";
import { uuidParam, v } from "../../lib/validate";
import type { AuthedEnv } from "../../types";
import { canManageFinance, canReadFinance, optText, reqText } from "./shared";

// Skema dasar TANPA default: PATCH memakai .partial() dan default tidak boleh menimpa nilai yang tidak dikirim.
const AccountBase = z.object({
  name: reqText(60, "Nama akun wajib diisi"),
  type: z.enum(CASH_ACCOUNT_TYPES, "Jenis akun tidak dikenal"),
  accountNumber: optText(40),
  holderName: optText(80),
  openingBalance: z.number().int("Saldo awal harus bilangan bulat").min(-MAX_CASH_AMOUNT).max(MAX_CASH_AMOUNT),
  active: z.boolean(),
});
const AccountCreate = AccountBase.extend({
  openingBalance: AccountBase.shape.openingBalance.default(0),
  active: AccountBase.shape.active.default(true),
});
const AccountPatch = AccountBase.partial();

/** Daftar akun + saldo (view) + jumlah transaksi. */
export async function listAccounts() {
  const rows = await db
    .select({
      id: cashAccounts.id,
      name: cashAccounts.name,
      type: cashAccounts.type,
      accountNumber: cashAccounts.accountNumber,
      holderName: cashAccounts.holderName,
      openingBalance: cashAccounts.openingBalance,
      active: cashAccounts.active,
      balance: sql<number>`coalesce((select b.balance from cash_account_balances b where b.account_id = ${cashAccounts.id}), ${cashAccounts.openingBalance})::float8`,
      // Kolom luar ditulis lengkap: query satu tabel merender ${cashAccounts.id} sebagai "id" saja, yang di dalam
      // subquery terikat ke t.id sehingga hitungan selalu 0 dan "Hapus" ditawarkan untuk akun yang sudah dipakai.
      txCount: sql<number>`(select count(*) from ${cashTransactions} t where t.account_id = cash_accounts.id)::int`,
    })
    .from(cashAccounts)
    .orderBy(asc(cashAccounts.name));
  // Akun aktif dulu, lalu nama
  return rows.sort((a, b) => Number(b.active) - Number(a.active));
}

export const accountRoutes = new Hono<AuthedEnv>()
  .get("/", canReadFinance, async (c) => c.json(await listAccounts()))

  .post("/", canManageFinance, v("json", AccountCreate), async (c) => {
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(cashAccounts).values(input).returning();
      await audit(c, tx, { action: "cash_account.create", entityType: "cash_account", entityId: created!.id, after: created });
      return created!;
    });
    return c.json(row, 201);
  })

  .patch("/:id", canManageFinance, v("param", uuidParam), v("json", AccountPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(cashAccounts).where(eq(cashAccounts.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Akun kas tidak ditemukan" });
      const [updated] = await tx.update(cashAccounts).set(input).where(eq(cashAccounts.id, id)).returning();
      await audit(c, tx, { action: "cash_account.update", entityType: "cash_account", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(row);
  })

  /** Hanya akun tanpa transaksi & pembayaran (lainnya cukup dinonaktifkan; FK menolak). */
  .delete("/:id", canManageFinance, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(cashAccounts).where(eq(cashAccounts.id, id)).for("update");
      if (!before) throw new HTTPException(404, { message: "Akun kas tidak ditemukan" });
      const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(cashTransactions).where(eq(cashTransactions.accountId, id));
      if (n > 0) throw new HTTPException(409, { message: `Akun kas sudah punya ${n} transaksi; nonaktifkan saja` });
      const [{ p } = { p: 0 }] = await tx.select({ p: count() }).from(payments).where(eq(payments.cashAccountId, id));
      if (p > 0) throw new HTTPException(409, { message: "Akun kas sudah dipakai di pembayaran; nonaktifkan saja" });
      await tx.delete(cashAccounts).where(eq(cashAccounts.id, id));
      await audit(c, tx, { action: "cash_account.delete", entityType: "cash_account", entityId: id, before });
    });
    return c.body(null, 204);
  });
