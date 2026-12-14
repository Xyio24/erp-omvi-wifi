/**
 * Buku kas: posting mutasi, transfer antar akun, baris pembalik (koreksi), dan "klaim" baris
 * manual (mis. hasil migrasi) oleh modul kasbon.
 *
 * Semua fungsi menerima `tx` supaya dipanggil atomik bersama perubahan lain & audit log-nya.
 * Nominal baris yang sudah tercatat tidak pernah diubah: koreksi selalu berupa baris pembalik
 * (arah berlawanan, nominal sama, reversalOfId = baris asli), sehingga view cash_account_balances
 * (saldo awal + Σ masuk − Σ keluar) tetap benar tanpa perubahan.
 */
import {
  cashTransactionLock,
  categoryAllowsDirection,
  oppositeDirection,
  SYSTEM_CASH_CATEGORIES,
  type CashDirection,
  type SystemCategoryKey,
} from "@omvi/core";
import { and, eq, inArray, isNull, type DbOrTx } from "@omvi/db";
import { cashAccounts, cashCategories, cashTransactions } from "@omvi/db/schema";
import { HTTPException } from "hono/http-exception";
import { randomUUID } from "node:crypto";

export type CashTransactionRow = typeof cashTransactions.$inferSelect;
export type NewCashTransaction = typeof cashTransactions.$inferInsert;
export type CashAccountRow = typeof cashAccounts.$inferSelect;
export type CashCategoryRow = typeof cashCategories.$inferSelect;

/** ID kategori sistem (dicari lewat systemKey, bukan nama). */
export async function systemCategoryId(tx: DbOrTx, key: SystemCategoryKey): Promise<string> {
  const [row] = await tx.select({ id: cashCategories.id }).from(cashCategories).where(eq(cashCategories.systemKey, key));
  if (!row) {
    throw new HTTPException(500, { message: `Kategori sistem "${SYSTEM_CASH_CATEGORIES[key].name}" belum ada. Jalankan migrasi database.` });
  }
  return row.id;
}

/** Akun untuk mutasi BARU harus ada & aktif. */
export async function getActiveAccount(tx: DbOrTx, accountId: string): Promise<CashAccountRow> {
  const [acc] = await tx.select().from(cashAccounts).where(eq(cashAccounts.id, accountId));
  if (!acc) throw new HTTPException(404, { message: "Akun kas tidak ditemukan" });
  if (!acc.active) throw new HTTPException(400, { message: `Akun kas "${acc.name}" nonaktif` });
  return acc;
}

/** Kategori untuk entri baru: ada, aktif, dan cocok dengan arah mutasi. */
export async function getUsableCategory(tx: DbOrTx, categoryId: string, direction: CashDirection): Promise<CashCategoryRow> {
  const [cat] = await tx.select().from(cashCategories).where(eq(cashCategories.id, categoryId));
  if (!cat) throw new HTTPException(404, { message: "Kategori tidak ditemukan" });
  if (!cat.active) throw new HTTPException(400, { message: `Kategori "${cat.name}" nonaktif` });
  if (!categoryAllowsDirection(cat.direction, direction)) {
    throw new HTTPException(400, {
      message: `Kategori "${cat.name}" hanya untuk ${cat.direction === "in" ? "pemasukan" : "pengeluaran"}`,
    });
  }
  return cat;
}

export async function postCashTransaction(tx: DbOrTx, values: NewCashTransaction): Promise<CashTransactionRow> {
  const [row] = await tx.insert(cashTransactions).values(values).returning();
  return row!;
}

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  txDate: string;
  description: string;
  counterparty?: string | null;
  createdBy: string | null;
}

/** Transfer antar akun: dua baris (keluar dari asal, masuk ke tujuan) dengan transferGroupId yang sama. */
export async function postTransfer(tx: DbOrTx, input: TransferInput) {
  if (input.fromAccountId === input.toAccountId) throw new HTTPException(400, { message: "Akun asal dan tujuan harus berbeda" });
  const from = await getActiveAccount(tx, input.fromAccountId);
  const to = await getActiveAccount(tx, input.toAccountId);
  const categoryId = await systemCategoryId(tx, "transfer");
  const transferGroupId = randomUUID();
  const common = {
    amount: input.amount,
    txDate: input.txDate,
    categoryId,
    description: input.description,
    counterparty: input.counterparty ?? null,
    transferGroupId,
    createdBy: input.createdBy,
  };
  const out = await postCashTransaction(tx, { ...common, accountId: from.id, direction: "out" });
  const inRow = await postCashTransaction(tx, { ...common, accountId: to.id, direction: "in" });
  return { transferGroupId, from, to, out, in: inRow };
}

/** Baris kas + ID baris pembaliknya (bila sudah dikoreksi). */
export async function getTransactionForUpdate(tx: DbOrTx, id: string): Promise<CashTransactionRow & { reversedById: string | null }> {
  const [row] = await tx.select().from(cashTransactions).where(eq(cashTransactions.id, id)).for("update");
  if (!row) throw new HTTPException(404, { message: "Transaksi kas tidak ditemukan" });
  const [rev] = await tx.select({ id: cashTransactions.id }).from(cashTransactions).where(eq(cashTransactions.reversalOfId, id));
  return { ...row, reversedById: rev?.id ?? null };
}

export interface ReverseOptions {
  reason: string;
  txDate: string;
  createdBy: string | null;
}

/**
 * Buat baris pembalik untuk satu baris atau satu pasang transfer (kedua kaki dibalik bersama,
 * dengan transferGroupId baru). Tidak memeriksa kunci modul: pemanggil yang memutuskan
 * (route buku kas memeriksa cashTransactionLock, modul kasbon/fee membalik barisnya sendiri).
 */
export async function reverseRows(tx: DbOrTx, originals: readonly CashTransactionRow[], opts: ReverseOptions): Promise<CashTransactionRow[]> {
  if (!originals.length) return [];
  const already = await tx
    .select({ id: cashTransactions.reversalOfId })
    .from(cashTransactions)
    .where(inArray(cashTransactions.reversalOfId, originals.map((o) => o.id)));
  if (already.length) throw new HTTPException(409, { message: "Transaksi ini sudah dikoreksi" });

  const newGroup = originals.some((o) => o.transferGroupId) ? randomUUID() : null;
  const out: CashTransactionRow[] = [];
  for (const o of originals) {
    out.push(
      await postCashTransaction(tx, {
        accountId: o.accountId,
        direction: oppositeDirection(o.direction),
        amount: o.amount,
        txDate: opts.txDate,
        categoryId: o.categoryId,
        description: `Koreksi: ${o.description} (${opts.reason})`.slice(0, 1000),
        transferGroupId: o.transferGroupId ? newGroup : null,
        refType: o.refType,
        refId: o.refId,
        customerId: o.customerId,
        staffId: o.staffId,
        counterparty: o.counterparty,
        reversalOfId: o.id,
        createdBy: opts.createdBy,
      }),
    );
  }
  return out;
}

/**
 * Koreksi dari buku kas: periksa kunci (baris modul lain ditolak), lalu balik baris tersebut
 * (transfer: kedua kakinya).
 */
export async function reverseFromCashBook(tx: DbOrTx, id: string, opts: ReverseOptions): Promise<{ originals: CashTransactionRow[]; reversals: CashTransactionRow[] }> {
  const row = await getTransactionForUpdate(tx, id);
  const lock = cashTransactionLock(row);
  if (!lock.canReverse) throw new HTTPException(409, { message: lock.reason ?? "Transaksi ini tidak bisa dikoreksi" });
  let originals: CashTransactionRow[] = [row];
  if (row.transferGroupId) {
    originals = await tx
      .select()
      .from(cashTransactions)
      .where(and(eq(cashTransactions.transferGroupId, row.transferGroupId), isNull(cashTransactions.reversalOfId)))
      .for("update");
  }
  const reversals = await reverseRows(tx, originals, opts);
  return { originals, reversals };
}

/**
 * Klaim baris kas manual yang sudah ada (mis. hasil migrasi sheet) untuk modul lain:
 * baris harus entri manual biasa yang belum dikoreksi, arah & nominalnya cocok.
 * Nominal tidak diubah; hanya tautan (refType/refId), kategori & pegawai yang diisi.
 */
export async function claimTransaction(
  tx: DbOrTx,
  id: string,
  expect: { direction: CashDirection; amount: number; refType: string; refId: string; categoryId: string; staffId: string | null },
): Promise<CashTransactionRow> {
  const row = await getTransactionForUpdate(tx, id);
  const lock = cashTransactionLock(row);
  if (!lock.canEditClassification) {
    throw new HTTPException(409, { message: "Hanya entri manual yang belum dikoreksi yang bisa ditautkan" });
  }
  if (row.direction !== expect.direction) {
    throw new HTTPException(400, { message: `Transaksi kas harus berupa uang ${expect.direction === "in" ? "masuk" : "keluar"}` });
  }
  if (row.amount !== expect.amount) throw new HTTPException(400, { message: "Nominal transaksi kas tidak sama" });
  const [updated] = await tx
    .update(cashTransactions)
    .set({ refType: expect.refType, refId: expect.refId, categoryId: expect.categoryId, staffId: expect.staffId ?? row.staffId })
    .where(eq(cashTransactions.id, id))
    .returning();
  return updated!;
}
