/**
 * Tulis buku kas (tab CASH & TRANSFER) ke cash_accounts + cash_transactions dalam SATU transaksi.
 * Dry-run menjalankan semua perintah lalu di-rollback.
 *
 * Per baris:
 *   - kategori dari aturan kata kunci (kategori dibuat bila belum ada);
 *   - pelanggan (kategori pembayaran & cashback): ID di keterangan, lalu nama persis, lalu kemiripan nama.
 *     Hanya kecocokan yang yakin yang langsung ditautkan; nama lemah/ambigu ditautkan bila dipastikan
 *     oleh pembayaran LOG Payment yang cocok, selain itu baris ditandai perlu ditinjau (needsReview);
 *   - pembayaran: uang masuk "pembayaran" ditautkan ke pembayaran hasil migrasi (refType "payment")
 *     bila tanggal + nominal + pelanggan + akun cocok, sehingga uangnya tidak terhitung dua kali;
 *   - pegawai (fee & kasbon): ditautkan bila namanya cocok dengan yakin.
 *
 * Idempoten: baris yang sudah ada dikenali dari akun + arah + tanggal + nominal + keterangan (baris kembar
 * dipasangkan berurutan). Setelah menulis, total per akun di database untuk baris-baris sheet dihitung
 * ulang dan HARUS sama persis dengan total sheet; selisih = error, semuanya di-rollback.
 */
import { randomUUID } from "node:crypto";
import { todayLocal } from "@omvi/core";
import { eq, inArray, sql, type DbOrTx } from "@omvi/db";
import { cashAccounts, cashCategories, cashTransactions, payments } from "@omvi/db/schema";
import { DryRunRollback, emptyChanges, type EntityChanges } from "../db-helpers";
import { auditWriter, customerCandidates, ensureCashAccount, staffCandidates, type CashAccountRow } from "../finance-db";
import type { Issues } from "../issues";
import { isConfident, matchName, type NameCandidate, type NameMatch } from "../name-match";
import { CATEGORY_DIRECTIONS, CATEGORY_NAMES, CUSTOMER_CATEGORIES, STAFF_CATEGORIES, type CashCategoryKey } from "./categories";
import { totalsByAccount, type CashPlan, type PlannedCashRow } from "./extract";
import { DATE_TOLERANCE_DAYS, linkPayments, type LinkOutcome, type LinkPayment, type LinkRow } from "./link";

export interface CashApplyOptions {
  update?: boolean;
  dryRun?: boolean;
}

export type CustomerMatchKind = NameMatch<NameCandidate>["kind"] | "payment";

export interface CashRowOutcome {
  at: string;
  customerCode: string | null;
  /** Cara pelanggan ditemukan ("payment" = dipastikan oleh pembayaran yang cocok). */
  customerMatch: CustomerMatchKind | null;
  paymentCode: string | null;
  /** Selisih hari tanggal bayar terhadap tanggal buku kas (0 = persis; null = tidak tertaut di migrasi ini). */
  paymentOffset: number | null;
  staffMatched: boolean;
  needsReview: boolean;
  reasons: string[];
  status: "created" | "updated" | "skipped";
}

export interface AccountCheck {
  account: string;
  rows: number;
  sheetIn: number;
  sheetOut: number;
  dbIn: number;
  dbOut: number;
  /** Saldo akun di view cash_account_balances (termasuk transaksi lain & saldo awal). */
  balance: number;
  /** Jumlah transaksi akun ini di database yang bukan dari baris sheet. */
  otherRows: number;
  ok: boolean;
}

export interface CashApplyResult {
  dryRun: boolean;
  blocked: boolean;
  transactions: EntityChanges;
  accountsCreated: string[];
  categoriesCreated: string[];
  rows: CashRowOutcome[];
  accounts: AccountCheck[];
  linkedPayments: number;
  needsReview: number;
}

export async function applyCash(db: DbOrTx, plan: CashPlan, issues: Issues, options: CashApplyOptions = {}): Promise<CashApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyCashTx(tx, plan, issues, { ...options, dryRun });
      if (dryRun || result.blocked) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result as CashApplyResult;
    throw e;
  }
}

interface Resolved {
  row: PlannedCashRow;
  accountId: string;
  existing: typeof cashTransactions.$inferSelect | null;
  match: NameMatch<NameCandidate & { code: string }> | null;
}

export async function applyCashTx(tx: DbOrTx, plan: CashPlan, issues: Issues, options: CashApplyOptions & { dryRun: boolean }): Promise<CashApplyResult> {
  const update = options.update ?? false;
  const result: CashApplyResult = {
    dryRun: options.dryRun,
    blocked: false,
    transactions: emptyChanges(),
    accountsCreated: [],
    categoriesCreated: [],
    rows: [],
    accounts: [],
    linkedPayments: 0,
    needsReview: 0,
  };
  const errorsBefore = issues.count("error");
  const audit = auditWriter(tx);

  // ----- Akun & kategori -----
  const accountCache = new Map<string, CashAccountRow & { created: boolean }>();
  const accountIds = new Map<string, string>();
  for (const r of plan.rows) {
    if (accountIds.has(r.account.name)) continue;
    const a = await ensureCashAccount(tx, r.account, audit, accountCache);
    if (a.created) result.accountsCreated.push(a.name);
    accountIds.set(r.account.name, a.id);
  }
  const categoryIds = await ensureCategories(tx, new Set(plan.rows.map((r) => r.category.key)), audit, result.categoriesCreated);

  // ----- Data acuan -----
  const customerList = await customerCandidates(tx);
  const customerCodeById = new Map(customerList.map((c) => [c.id, c.code]));
  const staffList = await staffCandidates(tx);
  const paymentRows = await tx
    .select({
      id: payments.id,
      code: payments.code,
      customerId: payments.customerId,
      amount: payments.amount,
      paidAt: payments.paidAt,
      proofDate: payments.proofDate,
      cashierLabel: payments.cashierLabel,
      accountName: cashAccounts.name,
    })
    .from(payments)
    .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
    .where(eq(payments.source, "migration"));
  const linkable: LinkPayment[] = paymentRows.map((p) => ({
    id: p.id,
    code: p.code,
    customerId: p.customerId,
    amount: p.amount,
    paidOn: todayLocal(p.paidAt),
    proofDate: p.proofDate,
    accountName: p.accountName,
  }));
  const paymentById = new Map(paymentRows.map((p) => [p.id, p]));

  // ----- Baris yang sudah ada di database (idempoten) -----
  const existingRows = accountIds.size
    ? await tx.select().from(cashTransactions).where(inArray(cashTransactions.accountId, [...accountIds.values()]))
    : [];
  const pool = new Map<string, (typeof cashTransactions.$inferSelect)[]>();
  for (const e of existingRows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const k = rowKey(e.accountId, e.direction, e.txDate, e.amount, e.description);
    pool.set(k, [...(pool.get(k) ?? []), e]);
  }
  const usedPayments = new Set<string>();
  const resolved: Resolved[] = plan.rows.map((row) => {
    const accountId = accountIds.get(row.account.name)!;
    const list = pool.get(rowKey(accountId, row.direction, row.txDate, row.amount, row.description));
    const existing = list?.shift() ?? null;
    if (existing?.refType === "payment" && existing.refId) usedPayments.add(existing.refId);
    const match = CUSTOMER_CATEGORIES.has(row.category.key) ? matchName(row.person.name, customerList, row.person.codes) : null;
    return { row, accountId, existing, match };
  });
  // Tautan lama dipertahankan; sisanya dicocokkan ulang (pembayaran yang sudah dipakai tidak diambil lagi)
  const linkRows: LinkRow[] = resolved
    .filter((x) => x.row.category.key === "payment" && x.row.direction === "in" && !(x.existing?.refType === "payment" && x.existing.refId))
    .map((x) => ({
      at: x.row.at,
      date: x.row.txDate,
      amount: x.row.amount,
      accountName: x.row.account.name,
      customerIds: candidateIds(x.match),
    }));
  const links = linkPayments(linkRows, linkable, usedPayments);

  // ----- Transfer antar akun: pasangan berbagi transferGroupId -----
  const transferGroups = new Map<string, string>();
  for (const x of resolved) {
    if (!x.row.transferPair || transferGroups.has(x.row.at)) continue;
    const id = x.existing?.transferGroupId ?? resolved.find((y) => y.row.at === x.row.transferPair)?.existing?.transferGroupId ?? randomUUID();
    transferGroups.set(x.row.at, id);
    transferGroups.set(x.row.transferPair, id);
  }

  // ----- Tulis -----
  const writtenIds = new Map<string, string[]>();
  for (const x of resolved) {
    const { row } = x;
    const reasons = [...row.reviewReasons];
    let customerId: string | null = null;
    let customerMatch: CustomerMatchKind | null = null;
    let paymentId: string | null = null;
    let paymentCode: string | null = null;
    let paymentOffset: number | null = null;
    let picLabel: string | null = null;

    if (x.existing?.refType === "payment" && x.existing.refId) {
      const p = paymentById.get(x.existing.refId);
      paymentId = x.existing.refId;
      paymentCode = p?.code ?? null;
      customerId = p?.customerId ?? x.existing.customerId;
      customerMatch = "payment";
      picLabel = p?.cashierLabel ?? x.existing.picLabel;
    } else if (x.match) {
      const link: LinkOutcome = links.get(row.at) ?? { kind: "none" };
      if (link.kind === "linked") {
        paymentId = link.payment.id;
        paymentCode = link.payment.code;
        paymentOffset = link.dateOffset;
        customerId = link.payment.customerId;
        customerMatch = isConfident(x.match) ? x.match.kind : "payment";
        picLabel = paymentById.get(link.payment.id)?.cashierLabel ?? null;
      } else {
        if (isConfident(x.match)) {
          customerId = x.match.candidate.id;
          customerMatch = x.match.kind;
        } else {
          customerMatch = x.match.kind;
          reasons.push(customerReason(x.match));
        }
        if (row.category.key === "payment") {
          if (link.kind === "account_mismatch") {
            reasons.push(`cocok dengan pembayaran ${link.payment.code} tetapi akunnya berbeda (${link.payment.accountName ?? "tanpa akun"})`);
          } else if (link.kind === "ambiguous") {
            reasons.push(`cocok dengan pembayaran beberapa pelanggan (${link.payments.map((p) => p.code).join(", ")})`);
          } else if (customerId) {
            reasons.push(`tidak ada pasangan di LOG Payment (nominal + akun, tanggal ±${DATE_TOLERANCE_DAYS} hari)`);
          }
        }
      }
    }

    let staffId: string | null = null;
    if (STAFF_CATEGORIES.has(row.category.key)) {
      const m = matchName(row.person.name, staffList);
      if (isConfident(m)) staffId = m.candidate.id;
    }

    const needsReview = reasons.length > 0;
    const values = {
      accountId: x.accountId,
      direction: row.direction,
      amount: row.amount,
      txDate: row.txDate,
      categoryId: categoryIds.get(row.category.key) ?? null,
      description: row.description,
      transferGroupId: transferGroups.get(row.at) ?? null,
      refType: paymentId ? "payment" : null,
      refId: paymentId,
      customerId,
      staffId,
      counterparty: row.counterparty,
      picLabel,
      needsReview,
    };
    let status: CashRowOutcome["status"];
    let id: string;
    if (x.existing) {
      id = x.existing.id;
      if (update) {
        await tx.update(cashTransactions).set({ ...values, updatedAt: new Date() }).where(eq(cashTransactions.id, id));
        await audit("cash_transaction.update", "cash_transaction", id, summary(row, paymentCode, needsReview), {
          categoryId: x.existing.categoryId,
          customerId: x.existing.customerId,
          refId: x.existing.refId,
          needsReview: x.existing.needsReview,
        });
        result.transactions.updated.push(row.at);
        status = "updated";
      } else {
        result.transactions.skipped.push(row.at);
        status = "skipped";
      }
    } else {
      const [created] = await tx.insert(cashTransactions).values(values).returning({ id: cashTransactions.id });
      id = created!.id;
      await audit("cash_transaction.create", "cash_transaction", id, summary(row, paymentCode, needsReview));
      result.transactions.created.push(row.at);
      status = "created";
    }
    writtenIds.set(x.accountId, [...(writtenIds.get(x.accountId) ?? []), id]);
    // Yang dilaporkan = isi database (baris lama tanpa --update tidak diubah)
    const final =
      status === "skipped"
        ? { customerId: x.existing!.customerId, refId: x.existing!.refType === "payment" ? x.existing!.refId : null, needsReview: x.existing!.needsReview }
        : { customerId, refId: paymentId, needsReview };
    if (final.refId) result.linkedPayments++;
    if (final.needsReview) result.needsReview++;
    result.rows.push({
      at: row.at,
      customerCode: final.customerId ? (customerCodeById.get(final.customerId) ?? null) : null,
      customerMatch,
      paymentCode: final.refId ? (paymentById.get(final.refId)?.code ?? null) : null,
      paymentOffset: final.refId ? paymentOffset : null,
      staffMatched: staffId !== null,
      needsReview: final.needsReview,
      reasons: final.needsReview ? reasons : [],
      status,
    });
  }

  // ----- Total per akun: database vs sheet (harus sama persis) -----
  result.accounts = await checkAccountTotals(tx, plan, accountIds, writtenIds, issues);
  result.blocked = issues.count("error") > errorsBefore;
  return result;
}

function rowKey(accountId: string, direction: string, txDate: string, amount: number, description: string): string {
  return [accountId, direction, txDate, amount, description.trim().toLowerCase()].join("|");
}

function candidateIds(m: NameMatch<NameCandidate> | null): string[] {
  if (!m) return [];
  if (m.kind === "ambiguous") return m.candidates.map((c) => c.id);
  if (m.kind === "none") return [];
  return [m.candidate.id];
}

function customerReason(m: NameMatch<NameCandidate & { code: string }>): string {
  switch (m.kind) {
    case "weak":
      return `pelanggan belum pasti (kemungkinan ${m.candidate.code}, skor ${m.score})`;
    case "ambiguous":
      return `nama cocok dengan beberapa pelanggan (${m.candidates.map((c) => c.code).join(", ")})`;
    case "none":
      return "pelanggan tidak ditemukan dari keterangan";
    default:
      return "";
  }
}

async function ensureCategories(tx: DbOrTx, keys: Set<CashCategoryKey>, audit: ReturnType<typeof auditWriter>, created: string[]): Promise<Map<CashCategoryKey, string>> {
  const rows = await tx.select({ id: cashCategories.id, name: cashCategories.name }).from(cashCategories);
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r.id]));
  const out = new Map<CashCategoryKey, string>();
  for (const key of keys) {
    const name = CATEGORY_NAMES[key];
    let id = byName.get(name.toLowerCase());
    if (!id) {
      const [row] = await tx.insert(cashCategories).values({ name, direction: CATEGORY_DIRECTIONS[key] }).returning({ id: cashCategories.id });
      id = row!.id;
      await audit("cash_category.create", "cash_category", id, { name, direction: CATEGORY_DIRECTIONS[key] });
      created.push(name);
    }
    out.set(key, id);
  }
  return out;
}

async function checkAccountTotals(
  tx: DbOrTx,
  plan: CashPlan,
  accountIds: Map<string, string>,
  writtenIds: Map<string, string[]>,
  issues: Issues,
): Promise<AccountCheck[]> {
  const out: AccountCheck[] = [];
  for (const t of totalsByAccount(plan.rows)) {
    const accountId = accountIds.get(t.account.name)!;
    const ids = writtenIds.get(accountId) ?? [];
    const rows = await tx
      .select({ id: cashTransactions.id, direction: cashTransactions.direction, amount: cashTransactions.amount })
      .from(cashTransactions)
      .where(eq(cashTransactions.accountId, accountId));
    const mine = new Set(ids);
    const fromSheet = rows.filter((r) => mine.has(r.id));
    const dbIn = fromSheet.filter((r) => r.direction === "in").reduce((s, r) => s + r.amount, 0);
    const dbOut = fromSheet.filter((r) => r.direction === "out").reduce((s, r) => s + r.amount, 0);
    // Saldo akun dari view (saldo awal + semua mutasi, termasuk yang bukan dari sheet)
    const balance = await tx
      .execute<{ balance: string }>(sql`select balance from cash_account_balances where account_id = ${accountId}`)
      .then((r) => r.rows[0]);
    const ok = dbIn === t.totalIn && dbOut === t.totalOut && fromSheet.length === t.rows;
    if (!ok) {
      issues.error(
        "",
        `Total ${t.account.name} di database (masuk ${dbIn}, keluar ${dbOut}, ${fromSheet.length} baris) berbeda dengan sheet (masuk ${t.totalIn}, keluar ${t.totalOut}, ${t.rows} baris)`,
      );
    }
    const otherRows = rows.length - fromSheet.length;
    if (otherRows) issues.warn("", `Akun ${t.account.name} berisi ${otherRows} transaksi lain di luar baris sheet; saldo akun ikut terpengaruh`);
    out.push({
      account: t.account.name,
      rows: t.rows,
      sheetIn: t.totalIn,
      sheetOut: t.totalOut,
      dbIn,
      dbOut,
      balance: Number(balance?.balance ?? 0),
      otherRows,
      ok,
    });
  }
  return out;
}

function summary(row: PlannedCashRow, paymentCode: string | null, needsReview: boolean) {
  return {
    source: row.at,
    account: row.account.name,
    direction: row.direction,
    amount: row.amount,
    txDate: row.txDate,
    category: CATEGORY_NAMES[row.category.key],
    payment: paymentCode,
    needsReview,
  };
}
