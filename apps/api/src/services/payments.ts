/**
 * Layanan pembayaran yang dipakai ulang modul lain (kasir, validasi PSB oleh super admin,
 * payment gateway). Semua fungsi bekerja di dalam transaksi pemanggil:
 *
 *   const result = await db.transaction((tx) =>
 *     recordPayment(tx, { subscriptionId, periods: 1, method: "cash", source: "psb", actor: paymentActor(c) }),
 *   );
 *   // SETELAH commit:
 *   await afterPaymentCommitted(result, actorUserId);   // buka isolir di MikroTik (antrean) bila perlu
 *   await sendPaymentConfirmation(c, result.payment.id);  // pesan WhatsApp KONFIRMASI_BAYAR
 *
 * recordPayment:
 * - mengunci baris layanan (SELECT ... FOR UPDATE) sehingga dua pembayaran bersamaan untuk layanan
 *   yang sama diterapkan berurutan dengan periode yang konsisten;
 * - menghitung periode & nominal lewat @omvi/core (planPayment), harga hanya dari tabel paket;
 * - memperbarui jatuh tempo dan membuka status isolir (status Aktif, isolatedSince dikosongkan);
 * - mencatat uang masuk ke buku kas (kategori sistem "Pembayaran Pelanggan") dan audit log.
 *
 * source "psb" juga boleh membayar layanan yang masih "menunggu pasang" (status tidak diubah di sini;
 * aktivasi tetap tugas validasi PSB).
 */
import {
  assertAmountOverride,
  formatDateId,
  formatPaymentCode,
  formatRupiah,
  PAYMENT_METHOD_LABELS,
  paymentCounterKey,
  planPayment,
  todayLocal,
  voidBlockedReason,
  type LocalDate,
  type PaymentMethod,
  type PaymentPlan,
} from "@omvi/core";
import { and, asc, desc, eq, isNull, sql, type DbOrTx } from "@omvi/db";
import {
  cashAccounts,
  cashTransactions,
  customers,
  messageTemplates,
  packages,
  paymentGatewayCharges,
  payments,
  staff,
  subscriptions,
} from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { auditActor, writeAudit, type AuditActor } from "../lib/audit";
import { nextCounterValue } from "../lib/counters";
import { wahaConfigured } from "../lib/whatsapp";
import { getSetting } from "../routes/settings";
import type { AuthedEnv } from "../types";
import { enqueueTemplateMessage } from "./messages";
import { systemCategoryId } from "./cash-ledger";
import { enqueueNetworkAction } from "./network-actions";
import { formatErrorForLog } from "@omvi/core";

export type PaymentRow = typeof payments.$inferSelect;
type SubscriptionRow = typeof subscriptions.$inferSelect;

/** Pelaku pembayaran: kasir yang login (staffId untuk rekap setoran per kasir). */
export interface PaymentActor extends AuditActor {
  staffId: string | null;
}

export function paymentActor(c: Context<AuthedEnv>): PaymentActor {
  return { ...auditActor(c), staffId: c.get("user").staffId };
}

export interface RecordPaymentInput {
  subscriptionId: string;
  /** Jumlah periode yang dibayar (1..12, default 1). */
  periods?: number;
  method: PaymentMethod;
  /** Akun kas tujuan. Tunai: default akun kas tunai pertama yang aktif. Transfer/gateway: wajib. */
  cashAccountId?: string | null;
  source: "cashier" | "psb" | "gateway";
  /** Nominal manual. Pemanggil WAJIB memastikan hak aksesnya (kasir: hanya admin). */
  amountOverride?: { amount: number; reason: string } | null;
  /** Tanggal pada bukti transfer. */
  proofDate?: LocalDate | null;
  notes?: string | null;
  /** Kunci idempoten (header Idempotency-Key): kunci sama = pembayaran pertama dikembalikan. */
  idempotencyKey?: string | null;
  actor: PaymentActor;
  /** Waktu pembayaran (default sekarang). Tanggal bayar = tanggal Asia/Jakarta dari waktu ini. */
  paidAt?: Date;
  /** Siklus hari (default pengaturan billing.cycleDays). */
  cycleDays?: number;
}

export interface RecordPaymentResult {
  payment: PaymentRow;
  /** true = kunci idempoten sudah pernah dipakai; pembayaran lama dikembalikan, tidak ada yang berubah. */
  replayed: boolean;
  /** Layanan sedang isolir dan dibuka kembali oleh pembayaran ini. */
  wasIsolated: boolean;
  /** Rencana periode (null untuk replay). */
  plan: PaymentPlan | null;
  subscription: Pick<SubscriptionRow, "id" | "status" | "nextDueDate" | "isolatedSince">;
  cashTransactionId: string | null;
}

/** Error aturan bisnis dari core -> HTTP 400. */
function rule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

async function findByIdempotencyKey(tx: DbOrTx, key: string): Promise<PaymentRow | undefined> {
  const [row] = await tx.select().from(payments).where(eq(payments.idempotencyKey, key));
  return row;
}

async function replayResult(tx: DbOrTx, existing: PaymentRow, subscriptionId: string): Promise<RecordPaymentResult> {
  if (existing.subscriptionId !== subscriptionId) {
    throw new HTTPException(409, { message: `Idempotency-Key sudah dipakai untuk pembayaran lain (${existing.code})` });
  }
  const [sub] = await tx
    .select({ id: subscriptions.id, status: subscriptions.status, nextDueDate: subscriptions.nextDueDate, isolatedSince: subscriptions.isolatedSince })
    .from(subscriptions)
    .where(eq(subscriptions.id, subscriptionId));
  return {
    payment: existing,
    replayed: true,
    wasIsolated: existing.restoredFromIsolation,
    plan: null,
    subscription: sub!,
    cashTransactionId: null,
  };
}

type CashAccountRow = typeof cashAccounts.$inferSelect;

async function resolveCashAccount(tx: DbOrTx, method: PaymentMethod, cashAccountId: string | null | undefined): Promise<CashAccountRow> {
  if (cashAccountId) {
    const [acc] = await tx.select().from(cashAccounts).where(eq(cashAccounts.id, cashAccountId));
    if (!acc) throw new HTTPException(400, { message: "Akun kas tidak ditemukan" });
    if (!acc.active) throw new HTTPException(400, { message: `Akun kas ${acc.name} sudah nonaktif` });
    if (method === "cash" && acc.type !== "cash") {
      throw new HTTPException(400, { message: "Pembayaran tunai harus masuk ke akun kas tunai" });
    }
    if (method === "transfer" && acc.type === "cash") {
      throw new HTTPException(400, { message: "Pembayaran transfer harus masuk ke rekening bank / e-wallet" });
    }
    return acc;
  }
  if (method === "cash") {
    const [acc] = await tx
      .select()
      .from(cashAccounts)
      .where(and(eq(cashAccounts.type, "cash"), eq(cashAccounts.active, true)))
      .orderBy(asc(cashAccounts.createdAt), asc(cashAccounts.name))
      .limit(1);
    if (!acc) throw new HTTPException(400, { message: "Belum ada akun kas tunai yang aktif" });
    return acc;
  }
  throw new HTTPException(400, { message: "Rekening tujuan wajib dipilih untuk pembayaran non-tunai" });
}

/** Catat pembayaran. Lihat komentar di atas file. */
export async function recordPayment(tx: DbOrTx, input: RecordPaymentInput): Promise<RecordPaymentResult> {
  const key = input.idempotencyKey ?? null;
  if (key) {
    const existing = await findByIdempotencyKey(tx, key);
    if (existing) return replayResult(tx, existing, input.subscriptionId);
  }

  const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, input.subscriptionId)).for("update");
  if (!sub) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  // Permintaan kembar (klik ganda) yang menunggu kunci di atas melihat pembayaran pertama di sini
  if (key) {
    const existing = await findByIdempotencyKey(tx, key);
    if (existing) return replayResult(tx, existing, input.subscriptionId);
  }

  const [pkg] = await tx.select().from(packages).where(eq(packages.id, sub.packageId));
  const [customer] = await tx.select({ code: customers.code, name: customers.name }).from(customers).where(eq(customers.id, sub.customerId));
  if (!pkg || !customer) throw new HTTPException(404, { message: "Data paket/pelanggan layanan ini tidak ditemukan" });

  const paidAt = input.paidAt ?? new Date();
  const paymentDate = todayLocal(paidAt);
  const cycleDays = input.cycleDays ?? (await getSetting("billing")).cycleDays;
  const plan = rule(() =>
    planPayment({
      status: sub.status,
      isFasum: sub.isFasum,
      allowPendingInstall: input.source === "psb",
      previousDueDate: sub.nextDueDate,
      paymentDate,
      periods: input.periods ?? 1,
      unitPrice: pkg.price,
      cycleDays,
    }),
  );

  let amount = plan.amount;
  let override: { normalAmount: number; reason: string } | null = null;
  if (input.amountOverride) {
    rule(() => assertAmountOverride(input.amountOverride!.amount, input.amountOverride!.reason));
    if (input.amountOverride.amount !== plan.amount) {
      amount = input.amountOverride.amount;
      override = { normalAmount: plan.amount, reason: input.amountOverride.reason.trim() };
    }
  }
  if (input.proofDate && input.proofDate > paymentDate) {
    throw new HTTPException(400, { message: "Tanggal bukti transfer tidak boleh setelah tanggal bayar" });
  }

  const account = await resolveCashAccount(tx, input.method, input.cashAccountId);
  const code = formatPaymentCode(paymentDate, await nextCounterValue(tx, paymentCounterKey(paymentDate)));

  const [payment] = await tx
    .insert(payments)
    .values({
      code,
      customerId: sub.customerId,
      subscriptionId: sub.id,
      amount,
      normalAmount: override?.normalAmount ?? null,
      amountOverrideReason: override?.reason ?? null,
      method: input.method,
      cashAccountId: account.id,
      paidAt,
      // clock_timestamp() (bukan defaultNow = awal transaksi): urutan "pembayaran terakhir" mengikuti
      // urutan penguncian layanan, jadi pembayaran bersamaan tetap bisa dibatalkan dari yang terakhir.
      createdAt: sql`clock_timestamp()`,
      proofDate: input.proofDate ?? null,
      periodStart: plan.periodStart,
      periodEnd: plan.periodEnd,
      periods: plan.periods,
      source: input.source,
      cashierStaffId: input.actor.staffId,
      cashierLabel: input.actor.label,
      notes: input.notes?.trim() || null,
      createdBy: input.actor.userId,
      idempotencyKey: key,
      previousDueDate: sub.nextDueDate,
      restoredFromIsolation: plan.wasIsolated,
      previousIsolatedSince: sub.isolatedSince,
    })
    .onConflictDoNothing({ target: payments.idempotencyKey })
    .returning();
  if (!payment) {
    // Kunci yang sama dipakai bersamaan untuk layanan lain (bug klien): jangan membuat pembayaran kedua.
    throw new HTTPException(409, { message: "Idempotency-Key sedang dipakai pembayaran lain; muat ulang lalu coba lagi" });
  }

  const before = { status: sub.status, nextDueDate: sub.nextDueDate, isolatedSince: sub.isolatedSince };
  const [updated] = await tx
    .update(subscriptions)
    .set({ nextDueDate: plan.periodEnd, ...(plan.wasIsolated ? { status: "active" as const, isolatedSince: null } : {}) })
    .where(eq(subscriptions.id, sub.id))
    .returning({ id: subscriptions.id, status: subscriptions.status, nextDueDate: subscriptions.nextDueDate, isolatedSince: subscriptions.isolatedSince });

  const [cashTx] = await tx
    .insert(cashTransactions)
    .values({
      accountId: account.id,
      direction: "in",
      amount,
      txDate: paymentDate,
      // Kategori sistem "Pembayaran Pelanggan" milik modul Keuangan (dicari lewat systemKey)
      categoryId: await systemCategoryId(tx, "customer_payment"),
      description: `Pembayaran ${code} · ${customer.code} ${customer.name}`,
      refType: "payment",
      refId: payment.id,
      customerId: sub.customerId,
      picLabel: input.actor.label,
      createdBy: input.actor.userId,
    })
    .returning();

  await writeAudit(tx, input.actor, {
    action: "payment.create",
    entityType: "payment",
    entityId: payment.id,
    after: { ...payment, cashAccountName: account.name, packageName: pkg.name, unitPrice: pkg.price },
  });
  await writeAudit(tx, input.actor, {
    action: plan.wasIsolated ? "subscription.payment_restore" : "subscription.payment",
    entityType: "subscription",
    entityId: sub.id,
    before,
    after: { ...updated, paymentId: payment.id, paymentCode: code },
  });
  await writeAudit(tx, input.actor, { action: "cash_transaction.create", entityType: "cash_transaction", entityId: cashTx!.id, after: cashTx });

  return { payment, replayed: false, wasIsolated: plan.wasIsolated, plan, subscription: updated!, cashTransactionId: cashTx!.id };
}

/**
 * Panggil SETELAH transaksi recordPayment commit: layanan yang dibuka dari isolir diantrekan untuk
 * dibuka juga di MikroTik. Tidak pernah melempar error (pembayaran sudah tersimpan).
 *
 * Pada replay (Idempotency-Key sama) aksi buka isolir diantrekan ulang selama layanan masih aktif:
 * bila proses mati setelah commit tetapi sebelum antrean terisi, percobaan ulang klien memulihkannya.
 * Aksi restore idempoten dan worker melewati job yang sudah tidak sesuai status layanan.
 */
export async function afterPaymentCommitted(result: RecordPaymentResult, actorUserId: string | null): Promise<void> {
  if (!result.wasIsolated) return;
  if (result.replayed && result.subscription.status !== "active") return;
  try {
    await enqueueNetworkAction({ action: "restore", subscriptionId: result.subscription.id, reason: "payment", actorUserId });
  } catch (e) {
    console.error(formatErrorForLog(`Gagal mengantrekan buka isolir setelah pembayaran ${result.payment.code}`, e));
  }
}

// ---------------------------------------------------------------------------
// Pembatalan (void)
// ---------------------------------------------------------------------------

export interface VoidPaymentInput {
  paymentId: string;
  reason: string;
  actor: AuditActor;
  now?: Date;
}

export interface VoidPaymentResult {
  payment: PaymentRow;
  subscriptionId: string;
  /** Pembayaran ini dulu membuka isolir; layanan dikembalikan ke status Isolir. */
  reIsolated: boolean;
  reversalTransactionId: string | null;
}

/**
 * Batalkan pembayaran: hanya pembayaran sah terakhir sebuah layanan. Jatuh tempo (dan status isolir
 * bila pembayaran ini yang membukanya) dikembalikan; uang dikeluarkan lagi dari buku kas lewat
 * transaksi pembalik. Tidak ada baris yang dihapus.
 */
export async function voidPayment(tx: DbOrTx, input: VoidPaymentInput): Promise<VoidPaymentResult> {
  const reason = input.reason.trim();
  if (!reason) throw new HTTPException(400, { message: "Alasan pembatalan wajib diisi" });

  const [head] = await tx.select({ subscriptionId: payments.subscriptionId }).from(payments).where(eq(payments.id, input.paymentId));
  if (!head) throw new HTTPException(404, { message: "Pembayaran tidak ditemukan" });
  // Urutan kunci sama dengan recordPayment (layanan dulu) supaya tidak saling menunggu
  const [sub] = head.subscriptionId
    ? await tx.select().from(subscriptions).where(eq(subscriptions.id, head.subscriptionId)).for("update")
    : [];
  const [payment] = await tx.select().from(payments).where(eq(payments.id, input.paymentId)).for("update");
  if (!payment) throw new HTTPException(404, { message: "Pembayaran tidak ditemukan" });

  const [latest] = payment.subscriptionId
    ? await tx
        .select({ id: payments.id, code: payments.code })
        .from(payments)
        .where(and(eq(payments.subscriptionId, payment.subscriptionId), isNull(payments.voidedAt)))
        .orderBy(desc(payments.createdAt), desc(payments.paidAt))
        .limit(1)
    : [];
  const blocked = voidBlockedReason({ payment, latest: latest ?? null, currentDueDate: sub?.nextDueDate ?? null });
  if (blocked || !sub) throw new HTTPException(409, { message: blocked ?? "Layanan pembayaran ini tidak ditemukan" });

  const now = input.now ?? new Date();
  const today = todayLocal(now);
  const [voided] = await tx
    .update(payments)
    .set({ voidedAt: now, voidReason: reason, voidedBy: input.actor.userId })
    .where(eq(payments.id, payment.id))
    .returning();

  const reIsolated = payment.restoredFromIsolation && sub.status === "active";
  const before = { status: sub.status, nextDueDate: sub.nextDueDate, isolatedSince: sub.isolatedSince };
  const [updated] = await tx
    .update(subscriptions)
    .set({
      nextDueDate: payment.previousDueDate,
      ...(reIsolated ? { status: "isolated" as const, isolatedSince: payment.previousIsolatedSince ?? today } : {}),
    })
    .where(eq(subscriptions.id, sub.id))
    .returning({ id: subscriptions.id, status: subscriptions.status, nextDueDate: subscriptions.nextDueDate, isolatedSince: subscriptions.isolatedSince });

  const [original] = await tx
    .select()
    .from(cashTransactions)
    .where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, payment.id), eq(cashTransactions.direction, "in")))
    .limit(1);
  let reversalId: string | null = null;
  if (original) {
    const [reversal] = await tx
      .insert(cashTransactions)
      .values({
        accountId: original.accountId,
        direction: "out",
        amount: original.amount,
        txDate: today,
        categoryId: original.categoryId,
        description: `Pembatalan ${payment.code}: ${reason}`,
        refType: "payment_void",
        refId: payment.id,
        // Baris pembalik buku kas: baris asli tampil "sudah dikoreksi" dan saldo tetap benar
        reversalOfId: original.id,
        customerId: payment.customerId,
        picLabel: input.actor.label,
        createdBy: input.actor.userId,
      })
      .returning();
    reversalId = reversal!.id;
    await writeAudit(tx, input.actor, { action: "cash_transaction.create", entityType: "cash_transaction", entityId: reversalId, after: reversal });
  }

  const gatewayReversals = payment.source === "gateway" ? await reverseGatewayChargeOnVoid(tx, payment, input.actor, today, reason) : [];

  await writeAudit(tx, input.actor, {
    action: "payment.void",
    entityType: "payment",
    entityId: payment.id,
    before: payment,
    after: { ...voided, reversalTransactionId: reversalId, gatewayReversalIds: gatewayReversals },
  });
  await writeAudit(tx, input.actor, {
    action: "subscription.payment_void",
    entityType: "subscription",
    entityId: sub.id,
    before,
    after: { ...updated, paymentId: payment.id, paymentCode: payment.code, reason },
  });

  return { payment: voided!, subscriptionId: sub.id, reIsolated, reversalTransactionId: reversalId };
}

/**
 * Pembayaran lewat payment gateway dibatalkan kasir: baris kas biaya admin (masuk) dan biaya provider (keluar)
 * milik charge-nya dibalik dengan baris pembalik, dan charge pindah ke status "review" (alasan payment_voided)
 * supaya staf menutupnya dengan catatan pengembalian dana. ERP tidak memicu refund di provider (selalu manual).
 * Idempoten: baris yang sudah punya pembalik tidak dibalik lagi. Mengembalikan id baris pembalik.
 */
async function reverseGatewayChargeOnVoid(tx: DbOrTx, payment: PaymentRow, actor: AuditActor, today: string, reason: string): Promise<string[]> {
  const [charge] = await tx.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.paymentId, payment.id)).for("update");
  if (!charge) return [];
  const rows = await tx
    .select()
    .from(cashTransactions)
    .where(and(eq(cashTransactions.refType, "gateway_charge"), eq(cashTransactions.refId, charge.id)));
  const reversed = new Set(rows.map((r) => r.reversalOfId).filter((x): x is string => Boolean(x)));
  const ids: string[] = [];
  for (const original of rows) {
    if (original.reversalOfId || reversed.has(original.id)) continue;
    const [reversal] = await tx
      .insert(cashTransactions)
      .values({
        accountId: original.accountId,
        direction: original.direction === "in" ? "out" : "in",
        amount: original.amount,
        txDate: today,
        categoryId: original.categoryId,
        description: `Pembatalan ${payment.code} (pembayaran online): ${reason}`,
        refType: "gateway_charge",
        refId: charge.id,
        reversalOfId: original.id,
        customerId: payment.customerId,
        picLabel: actor.label,
        createdBy: actor.userId,
      })
      .returning();
    ids.push(reversal!.id);
    await writeAudit(tx, actor, { action: "cash_transaction.create", entityType: "cash_transaction", entityId: reversal!.id, after: reversal });
  }
  if (charge.status === "paid") {
    await tx
      .update(paymentGatewayCharges)
      .set({ status: "review", reviewReason: "payment_voided", resolvedAt: null, resolvedBy: null, resolutionNote: null, failureReason: `Pembayaran ${payment.code} dibatalkan kasir: ${reason}`.slice(0, 300) })
      .where(eq(paymentGatewayCharges.id, charge.id));
    await writeAudit(tx, actor, {
      action: "gateway.charge_review",
      entityType: "payment_gateway_charge",
      entityId: charge.id,
      before: { status: charge.status },
      after: { status: "review", reason: "payment_voided", paymentId: payment.id, paymentCode: payment.code, reversedCashRows: ids.length },
    });
  }
  return ids;
}

/** Panggil SETELAH transaksi voidPayment commit: layanan yang kembali isolir diantrekan untuk diisolir di MikroTik. */
export async function afterVoidCommitted(result: VoidPaymentResult, actorUserId: string | null): Promise<void> {
  if (!result.reIsolated) return;
  try {
    await enqueueNetworkAction({ action: "isolate", subscriptionId: result.subscriptionId, reason: "manual", actorUserId });
  } catch (e) {
    console.error(formatErrorForLog(`Gagal mengantrekan isolir setelah pembatalan ${result.payment.code}`, e));
  }
}

// ---------------------------------------------------------------------------
// Konfirmasi WhatsApp (template KONFIRMASI_BAYAR)
// ---------------------------------------------------------------------------

export const PAYMENT_CONFIRMATION_TEMPLATE = "KONFIRMASI_BAYAR";

export type PaymentConfirmation =
  | {
      ok: true;
      mode: "auto" | "manual";
      messageId: string;
      status: string;
      holdReason: string | null;
      /** false = pesan untuk pembayaran ini sudah pernah dibuat (dikembalikan apa adanya). */
      created: boolean;
      text: string;
      waMeLink: string | null;
    }
  | { ok: false; error: string };

/** Teks metode bayar di pesan & kuitansi: "Tunai", "Transfer Rekening X". */
export function paymentMethodText(method: PaymentMethod, cashAccountName: string | null): string {
  if (method === "transfer" && cashAccountName) return `Transfer ${cashAccountName}`;
  return PAYMENT_METHOD_LABELS[method];
}

/**
 * Mode kirim: template "both" dikirim otomatis hanya bila kirim otomatis WhatsApp aktif dan WAHA
 * terkonfigurasi; selain itu manual (teks + link wa.me untuk kasir) supaya tidak dobel dengan
 * pesan yang ditahan lalu terkirim belakangan.
 */
async function confirmationMode(): Promise<"auto" | "manual"> {
  const [template] = await db.select({ sendMode: messageTemplates.sendMode }).from(messageTemplates).where(eq(messageTemplates.key, PAYMENT_CONFIRMATION_TEMPLATE));
  if (!template) throw new HTTPException(404, { message: `Template ${PAYMENT_CONFIRMATION_TEMPLATE} tidak ditemukan` });
  if (template.sendMode === "manual") return "manual";
  if (template.sendMode === "auto") return "auto";
  const wa = await getSetting("whatsapp");
  return wa.autoEnabled && wahaConfigured().configured ? "auto" : "manual";
}

/**
 * Buat pesan konfirmasi pembayaran untuk pelanggan (idempoten per pembayaran). Dipanggil SETELAH
 * pembayaran commit; kegagalan (mis. nomor WhatsApp kosong) dikembalikan sebagai { ok: false }
 * tanpa membatalkan pembayaran.
 */
export async function sendPaymentConfirmation(c: Context<AuthedEnv> | null, paymentId: string): Promise<PaymentConfirmation> {
  try {
    const [row] = await db
      .select({
        payment: payments,
        packageName: packages.name,
        cashAccountName: cashAccounts.name,
        cashierName: staff.name,
      })
      .from(payments)
      .leftJoin(subscriptions, eq(subscriptions.id, payments.subscriptionId))
      .leftJoin(packages, eq(packages.id, subscriptions.packageId))
      .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
      .leftJoin(staff, eq(staff.id, payments.cashierStaffId))
      .where(eq(payments.id, paymentId));
    if (!row) throw new HTTPException(404, { message: "Pembayaran tidak ditemukan" });
    const p = row.payment;
    if (p.voidedAt) throw new HTTPException(409, { message: "Pembayaran sudah dibatalkan" });

    const mode = await confirmationMode();
    const variables = {
      tanggal_bayar: formatDateId(todayLocal(p.paidAt)),
      metode_bayar: paymentMethodText(p.method, row.cashAccountName),
      nominal: formatRupiah(p.amount),
      paket: row.packageName ?? "-",
      jatuh_tempo_sebelumnya: p.periodStart ? formatDateId(p.periodStart, "dd/mmm/yy") : "-",
      jatuh_tempo: p.periodEnd ? formatDateId(p.periodEnd, "dd/mmm/yy") : "-",
      kasir: p.cashierLabel ?? row.cashierName ?? "-",
    };
    const result = await db.transaction((tx) =>
      enqueueTemplateMessage(
        {
          templateKey: PAYMENT_CONFIRMATION_TEMPLATE,
          to: { type: "customer", customerId: p.customerId },
          variables,
          ref: { type: "payment", id: p.id },
          mode,
          dedupeKey: `payment:${p.id}:konfirmasi`,
        },
        { tx, c: c ?? undefined },
      ),
    );
    return {
      ok: true,
      mode: result.message.channel === "manual" ? "manual" : "auto",
      messageId: result.message.id,
      status: result.message.status,
      holdReason: result.message.holdReason,
      created: result.created,
      text: result.text,
      waMeLink: result.waMeLink,
    };
  } catch (e) {
    if (e instanceof HTTPException) return { ok: false, error: e.message };
    console.error(formatErrorForLog(`Gagal membuat pesan konfirmasi pembayaran ${paymentId}`, e));
    return { ok: false, error: "Pesan konfirmasi gagal dibuat" };
  }
}
