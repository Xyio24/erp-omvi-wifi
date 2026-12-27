/**
 * Tulis riwayat pembayaran (LOG Payment) ke tabel payments dalam SATU transaksi, source "migration".
 * Dry-run menjalankan semua perintah lalu di-rollback.
 *
 * Pelanggan dicari lewat ID lamanya (hasil migrasi pelanggan). ID yang tidak ada di database dilewati
 * dengan peringatan (pelanggan berhenti / salah ketik); bila TIDAK SATU PUN ada, itu error: migrasi
 * pelanggan belum dijalankan.
 *
 * Idempoten: pembayaran dicari lewat kode kuitansi migrasi (MIG-...). Yang sudah ada dilewati, kecuali
 * dengan opsi update. Buku kas TIDAK ditulis di sini: migrasi "cash" menautkan baris buku kas ke
 * pembayaran ini (refType "payment") supaya uangnya tidak terhitung dua kali.
 */
import { and, eq, inArray, ne, type DbOrTx } from "@omvi/db";
import { customers, payments, subscriptions } from "@omvi/db/schema";
import { DryRunRollback, emptyChanges, type EntityChanges } from "../db-helpers";
import { auditWriter, ensureCashAccount, staffByExactName, staffCandidates, type CashAccountRow } from "../finance-db";
import type { Issues } from "../issues";
import { CLI_WORDING, type Wording } from "../wording";
import type { PaymentPlan, PlannedPayment } from "./extract";

export interface PaymentApplyOptions {
  update?: boolean;
  dryRun?: boolean;
  /** Teks pesan (bawaan CLI). */
  wording?: Wording;
}

export interface PaymentApplyResult {
  dryRun: boolean;
  blocked: boolean;
  payments: EntityChanges;
  /** Baris yang pelanggannya tidak ada di database. */
  missingCustomers: string[];
  /** Total nominal yang ditulis/ada di database untuk baris rencana (tanpa yang dilewati). */
  writtenTotal: number;
  accountsCreated: string[];
  cashierMatched: number;
}

export async function applyPayments(db: DbOrTx, plan: PaymentPlan, issues: Issues, options: PaymentApplyOptions = {}): Promise<PaymentApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyPaymentsTx(tx, plan, issues, { ...options, dryRun });
      if (dryRun || result.blocked) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result as PaymentApplyResult;
    throw e;
  }
}

export async function applyPaymentsTx(tx: DbOrTx, plan: PaymentPlan, issues: Issues, options: PaymentApplyOptions & { dryRun: boolean }): Promise<PaymentApplyResult> {
  const update = options.update ?? false;
  const result: PaymentApplyResult = {
    dryRun: options.dryRun,
    blocked: false,
    payments: emptyChanges(),
    missingCustomers: [],
    writtenTotal: 0,
    accountsCreated: [],
    cashierMatched: 0,
  };
  const errorsBefore = issues.count("error");
  const audit = auditWriter(tx);

  // ----- Data acuan -----
  const codes = [...new Set(plan.payments.map((p) => p.customerCode))];
  const customerRows = codes.length
    ? await tx.select({ id: customers.id, code: customers.code }).from(customers).where(inArray(customers.code, codes))
    : [];
  const customerByCode = new Map(customerRows.map((c) => [c.code, c.id]));
  if (plan.payments.length && !customerRows.length) {
    issues.error("", "Tidak ada satu pun ID pelanggan LOG Payment di database. Jalankan migrasi topologi & pelanggan lebih dulu");
  }
  const subs = customerRows.length
    ? await tx
        .select({ id: subscriptions.id, customerId: subscriptions.customerId, pppoe: subscriptions.pppoeUsername })
        .from(subscriptions)
        .where(and(inArray(subscriptions.customerId, customerRows.map((c) => c.id)), ne(subscriptions.status, "terminated")))
    : [];
  const staffList = await staffCandidates(tx);
  const accountCache = new Map<string, CashAccountRow & { created: boolean }>();

  const missingReported = new Set<string>();
  for (const p of plan.payments) {
    const customerId = customerByCode.get(p.customerCode);
    if (!customerId) {
      result.missingCustomers.push(p.code);
      if (!missingReported.has(p.customerCode)) {
        missingReported.add(p.customerCode);
        const n = plan.payments.filter((x) => x.customerCode === p.customerCode).length;
        issues.warn(p.where, `Pelanggan ${p.customerCode} tidak ada di database; ${n} pembayaran ID ini dilewati (pelanggan berhenti atau salah ketik?)`, p.customerCode);
      }
      continue;
    }
    const subscriptionId = pickSubscription(subs, customerId, p.customerCode);
    let cashAccountId: string | null = null;
    if (p.account) {
      const account = await ensureCashAccount(tx, p.account, audit, accountCache);
      if (account.created && !result.accountsCreated.includes(account.name)) result.accountsCreated.push(account.name);
      cashAccountId = account.id;
    }
    const cashierStaffId = staffByExactName(staffList, p.cashierLabel);
    if (cashierStaffId) result.cashierMatched++;

    const values = {
      customerId,
      subscriptionId,
      amount: p.amount,
      method: p.method,
      cashAccountId,
      paidAt: p.paidAt,
      proofDate: p.proofDate,
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      periods: 1,
      source: "migration" as const,
      cashierStaffId,
      cashierLabel: p.cashierLabel,
      notes: notesOf(p),
    };
    const [existing] = await tx.select().from(payments).where(eq(payments.code, p.code));
    if (existing) {
      if (existing.customerId !== customerId) {
        issues.error(p.where, `Kode ${p.code} di database milik pelanggan lain; tidak diubah`, p.customerCode);
        continue;
      }
      if (!update) {
        // Kode sama belum tentu baris sama: urutan -n mengikuti urutan baris di sheet. Beri tanda bila isinya beda.
        const diffs = [
          existing.amount !== p.amount ? `nominal ${existing.amount} (database) vs ${p.amount} (sheet)` : null,
          existing.paidAt.getTime() !== p.paidAt.getTime() ? "waktu bayar" : null,
          existing.periodStart !== p.periodStart || existing.periodEnd !== p.periodEnd ? "periode" : null,
        ].filter((d): d is string => d !== null);
        if (diffs.length) {
          issues.warn(p.where, `Kode ${p.code} sudah ada di database tetapi isinya berbeda dari sheet (${diffs.join("; ")}); dilewati. ${(options.wording ?? CLI_WORDING).paymentDiffAdvice}`, p.customerCode);
        }
        result.payments.skipped.push(p.code);
        result.writtenTotal += existing.amount;
        continue;
      }
      await tx.update(payments).set({ ...values, updatedAt: new Date() }).where(eq(payments.id, existing.id));
      await audit("payment.update", "payment", existing.id, summary(p), {
        amount: existing.amount,
        method: existing.method,
        paidAt: existing.paidAt,
        periodStart: existing.periodStart,
        periodEnd: existing.periodEnd,
      });
      result.payments.updated.push(p.code);
    } else {
      const [created] = await tx
        .insert(payments)
        .values({ code: p.code, ...values })
        .returning({ id: payments.id });
      await audit("payment.create", "payment", created!.id, summary(p));
      result.payments.created.push(p.code);
    }
    result.writtenTotal += p.amount;
  }

  result.blocked = issues.count("error") > errorsBefore;
  return result;
}

/** Layanan pelanggan: yang username PPPoE-nya = ID pelanggan, atau satu-satunya layanan aktif. */
function pickSubscription(subs: { id: string; customerId: string; pppoe: string }[], customerId: string, code: string): string | null {
  const own = subs.filter((s) => s.customerId === customerId);
  return (own.find((s) => s.pppoe === code) ?? (own.length === 1 ? own[0] : undefined))?.id ?? null;
}

function notesOf(p: PlannedPayment): string {
  return `Migrasi LOG Payment baris ${p.row}${p.firstPayment ? " (pembayaran pertama PSB)" : ""}${p.methodLabel ? `; metode di sheet: ${p.methodLabel}` : ""}`;
}

function summary(p: PlannedPayment) {
  return {
    code: p.code,
    customer: p.customerCode,
    amount: p.amount,
    method: p.method,
    account: p.account?.name ?? null,
    paidAt: p.paidAt.toISOString(),
    proofDate: p.proofDate,
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    cashierLabel: p.cashierLabel,
    source: `LOG Payment baris ${p.row}`,
  };
}
