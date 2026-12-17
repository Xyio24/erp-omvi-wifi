/**
 * Payment gateway QRIS / virtual account (provider-agnostic).
 *
 * Alur:
 *   createGatewayCheckout -> charge "pending" + QR/VA dari provider (adapter di @omvi/payment-gateway)
 *   pelanggan membayar   -> provider memanggil /api/webhooks/payments/:provider (lihat routes/webhooks.ts)
 *   handleGatewayWebhook -> verifikasi tanda tangan, dedupe event, SATU transaksi:
 *                           recordPayment(source "gateway") + charge paid + catatan biaya kas
 *   setelah commit       -> afterPaymentCommitted (buka isolir) + pesan KONFIRMASI_BAYAR
 *
 * Aturan uang (decideSettlement di @omvi/core): nominal wajib sama persis, lingkungan (sandbox/produksi) wajib
 * cocok, dan periode yang sudah dibayar lewat kasir sesudah checkout ditahan untuk tinjauan (pengembalian dana).
 * Charge kedaluwarsa yang dibayar belakangan TETAP diposting bila tidak ada konflik (uang sudah masuk ke provider).
 * Tidak pernah memposting otomatis untuk nominal berbeda atau charge tidak dikenal.
 */
import { randomBytes } from "node:crypto";
import {
  ACTIVE_GATEWAY_PROVIDERS,
  DEFAULT_PAYMENT_GATEWAY_SETTINGS,
  decideSettlement,
  estimateProviderFee,
  gatewayCheckoutAmount,
  gatewayPublicSettings,
  gatewayReference,
  isChargeOpen,
  MAX_PENDING_CHARGES_PER_SUBSCRIPTION,
  nextStatusAfterNotice,
  paymentBlockedReason,
  planPayment,
  todayLocal,
  type ActiveGatewayProvider,
  type ChargeStatus,
  type GatewayChannel,
  type GatewayEnvironment,
  type GatewayPublicSettings,
  type PaymentGatewaySettings,
  type ReviewReason,
} from "@omvi/core";
import { and, desc, eq, gt, isNull, sql, type DbOrTx } from "@omvi/db";
import {
  cashAccounts,
  cashTransactions,
  customers,
  packages,
  payments,
  paymentGatewayCharges,
  paymentGatewayCredentials,
  paymentGatewayEvents,
  subscriptions,
} from "@omvi/db/schema";
import {
  buildSimulatorWebhook,
  getGatewayAdapter,
  sha256Hex,
  SIMULATOR_SIGNATURE_HEADER,
  GatewayError,
  type FetchLike,
  type GatewayCredentials,
  type HeaderGetter,
  type NormalizedNotification,
} from "@omvi/payment-gateway";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { env } from "../env";
import { writeAudit, type AuditActor } from "../lib/audit";
import { createSecretBox } from "../lib/secrets";
import { getSetting, getSettingOrDefault } from "../routes/settings";
import { systemCategoryId } from "./cash-ledger";
import { afterPaymentCommitted, recordPayment, sendPaymentConfirmation, type PaymentActor, type RecordPaymentResult } from "./payments";
import { formatErrorForLog } from "@omvi/core";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

export type ChargeRow = typeof paymentGatewayCharges.$inferSelect;

// ---------------------------------------------------------------------------
// Pengaturan & kredensial
// ---------------------------------------------------------------------------

/** Ganti fetch yang dipakai adapter (tes). null = fetch global. */
let fetchOverride: FetchLike | undefined;
export function setGatewayFetch(fetchImpl: FetchLike | null): void {
  fetchOverride = fetchImpl ?? undefined;
}

export function adapterFor(provider: ActiveGatewayProvider) {
  return getGatewayAdapter(provider, fetchOverride);
}

export function getGatewaySettings(): Promise<PaymentGatewaySettings> {
  return getSettingOrDefault("payment_gateway", DEFAULT_PAYMENT_GATEWAY_SETTINGS);
}

/** Kunci tersimpan untuk satu provider & lingkungan (didekripsi), atau null. */
export async function loadGatewayCredentials(provider: ActiveGatewayProvider, environment: GatewayEnvironment, tx: DbOrTx = db): Promise<GatewayCredentials | null> {
  const [row] = await tx
    .select()
    .from(paymentGatewayCredentials)
    .where(and(eq(paymentGatewayCredentials.provider, provider), eq(paymentGatewayCredentials.environment, environment)));
  if (!row) return null;
  return { environment, apiKey: row.apiKeyEnc ? box.decrypt(row.apiKeyEnc) : null, webhookSecret: row.webhookSecretEnc ? box.decrypt(row.webhookSecretEnc) : null };
}

/** Semua kunci provider (satu per lingkungan) untuk verifikasi webhook. */
async function loadCandidateCredentials(provider: ActiveGatewayProvider): Promise<GatewayCredentials[]> {
  const rows = await db.select().from(paymentGatewayCredentials).where(eq(paymentGatewayCredentials.provider, provider));
  return rows.map((row) => ({
    environment: row.environment,
    apiKey: row.apiKeyEnc ? box.decrypt(row.apiKeyEnc) : null,
    webhookSecret: row.webhookSecretEnc ? box.decrypt(row.webhookSecretEnc) : null,
  }));
}

/** Rahasia HMAC simulator: dibuat otomatis (acak) saat pertama dipakai; hanya server yang tahu. */
export async function ensureSimulatorSecret(environment: GatewayEnvironment): Promise<string> {
  const existing = await loadGatewayCredentials("simulator", environment);
  if (existing?.webhookSecret) return existing.webhookSecret;
  const secret = randomBytes(32).toString("hex");
  await db
    .insert(paymentGatewayCredentials)
    .values({ provider: "simulator", environment, webhookSecretEnc: box.encrypt(secret) })
    .onConflictDoUpdate({
      target: [paymentGatewayCredentials.provider, paymentGatewayCredentials.environment],
      set: { webhookSecretEnc: box.encrypt(secret), updatedAt: new Date() },
      setWhere: isNull(paymentGatewayCredentials.webhookSecretEnc),
    });
  // Dua permintaan bersamaan: pemenang yang tersimpan, baca ulang supaya semuanya memakai rahasia yang sama
  return (await loadGatewayCredentials("simulator", environment))?.webhookSecret ?? secret;
}

/** Kunci tersimpan dan siap dipakai untuk provider & lingkungan terpilih? */
async function credentialsReady(cfg: PaymentGatewaySettings): Promise<boolean> {
  if (cfg.provider === "none") return false;
  if (cfg.provider === "simulator") return cfg.environment !== "production";
  const creds = await loadGatewayCredentials(cfg.provider, cfg.environment);
  if (!creds?.apiKey) return false;
  // Xendit memverifikasi webhook dengan callback token: tanpa itu pembayaran tidak akan pernah terposting
  return cfg.provider === "midtrans" || Boolean(creds.webhookSecret);
}

/**
 * Isi publik untuk portal pelanggan & kasir: { enabled, channels, banks }. Tanpa kunci atau data internal.
 * Kontrak dipakai portal pelanggan; jangan ubah bentuknya tanpa koordinasi.
 */
export async function getGatewaySettingsPublic(): Promise<GatewayPublicSettings> {
  const cfg = await getGatewaySettings();
  return gatewayPublicSettings(cfg, await credentialsReady(cfg));
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

/** Pelaku checkout. userId terisi = staf ERP; null = portal pelanggan / sistem. */
export interface GatewayActor extends AuditActor {
  requestSource?: "staff" | "portal" | "system";
}

export interface CreateCheckoutInput {
  subscriptionId: string;
  periods: number;
  channel: GatewayChannel;
  /** Wajib untuk channel "va"; harus ada di daftar bank pengaturan. */
  bankCode?: string | null;
  actor: GatewayActor;
}

export interface CheckoutResult {
  checkoutId: string;
  provider: ActiveGatewayProvider;
  channel: GatewayChannel;
  amount: number;
  expiresAt: Date;
  qrString?: string;
  vaNumber?: string;
  bankCode?: string;
  payUrl?: string;
  /** Biaya admin yang sudah termasuk di amount. */
  adminFee: number;
  /** true = QR/VA yang masih berlaku untuk layanan & pilihan yang sama dipakai ulang. */
  reused: boolean;
}

function checkoutResult(charge: ChargeRow, reused: boolean): CheckoutResult {
  return {
    checkoutId: charge.id,
    provider: charge.provider,
    channel: charge.channel,
    amount: charge.amount,
    expiresAt: charge.expiresAt,
    ...(charge.qrString ? { qrString: charge.qrString } : {}),
    ...(charge.vaNumber ? { vaNumber: charge.vaNumber } : {}),
    ...(charge.bankCode ? { bankCode: charge.bankCode } : {}),
    ...(charge.payUrl ? { payUrl: charge.payUrl } : {}),
    adminFee: charge.adminFee,
    reused,
  };
}

/** Nama pendek tanpa data pribadi untuk label di provider. */
function chargeLabel(customerCode: string): string {
  return `Internet ${customerCode}`;
}

/**
 * Buat QR/VA pembayaran untuk satu layanan. Nominal = harga paket x periode + biaya admin (pengaturan).
 * Charge disimpan DULU (pending) lalu provider dipanggil di luar transaksi; bila provider gagal, charge
 * ditandai gagal dan error 502 dikembalikan. QR/VA yang masih berlaku dengan pilihan sama dipakai ulang.
 */
export async function createGatewayCheckout(input: CreateCheckoutInput): Promise<CheckoutResult> {
  const cfg = await getGatewaySettings();
  if (cfg.provider === "none") throw new HTTPException(409, { message: "Pembayaran online belum diaktifkan" });
  const provider = cfg.provider;
  if (provider === "simulator" && cfg.environment === "production") throw new HTTPException(409, { message: "Simulator tidak boleh dipakai di lingkungan production" });
  if (!(await credentialsReady(cfg))) throw new HTTPException(409, { message: "Kunci API payment gateway belum disimpan" });
  if (!cfg.cashAccountId) throw new HTTPException(409, { message: "Akun kas tujuan pembayaran online belum dipilih di Pengaturan" });
  if (!cfg.channels[input.channel]) throw new HTTPException(400, { message: "Kanal pembayaran ini tidak diaktifkan" });
  let bankCode: string | null = null;
  if (input.channel === "va") {
    bankCode = (input.bankCode ?? "").toUpperCase();
    if (!bankCode) throw new HTTPException(400, { message: "Bank virtual account wajib dipilih" });
    if (!(cfg.banks as string[]).includes(bankCode)) throw new HTTPException(400, { message: "Bank ini tidak tersedia untuk virtual account" });
  }
  // Simulator tidak memakai kunci API (tidak ada jaringan)
  const creds: GatewayCredentials | null = provider === "simulator" ? { environment: cfg.environment, apiKey: null, webhookSecret: null } : await loadGatewayCredentials(provider, cfg.environment);
  if (!creds) throw new HTTPException(409, { message: "Kunci API payment gateway belum disimpan" });

  const now = new Date();
  const { cycleDays } = await getSetting("billing");
  const created = await db.transaction(async (tx) => {
    // Kunci layanan: dua checkout bersamaan untuk layanan yang sama diproses berurutan (batas charge terbuka)
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, input.subscriptionId)).for("update");
    if (!sub) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
    const blocked = paymentBlockedReason({ status: sub.status, isFasum: sub.isFasum });
    if (blocked) throw new HTTPException(400, { message: blocked });
    const [pkg] = await tx.select().from(packages).where(eq(packages.id, sub.packageId));
    const [customer] = await tx.select({ id: customers.id, code: customers.code }).from(customers).where(eq(customers.id, sub.customerId));
    if (!pkg || !customer) throw new HTTPException(404, { message: "Data paket/pelanggan layanan ini tidak ditemukan" });

    let amounts;
    try {
      amounts = gatewayCheckoutAmount({ unitPrice: pkg.price, periods: input.periods, adminFee: cfg.adminFee });
      // Validasi aturan periode yang sama dengan kasir (status layanan, harga paket)
      planPayment({ status: sub.status, isFasum: sub.isFasum, previousDueDate: sub.nextDueDate, paymentDate: todayLocal(now), periods: input.periods, unitPrice: pkg.price, cycleDays });
    } catch (e) {
      throw new HTTPException(400, { message: (e as Error).message });
    }

    const open = await tx
      .select()
      .from(paymentGatewayCharges)
      .where(and(eq(paymentGatewayCharges.subscriptionId, sub.id), eq(paymentGatewayCharges.status, "pending")))
      .orderBy(desc(paymentGatewayCharges.createdAt));
    const stillOpen = open.filter((c) => isChargeOpen(c, now));
    const same = stillOpen.find(
      (c) => c.provider === provider && c.environment === cfg.environment && c.channel === input.channel && c.bankCode === bankCode && c.periods === input.periods && c.amount === amounts.totalAmount && (c.qrString || c.vaNumber),
    );
    if (same) return { charge: same, reused: true };
    if (stillOpen.length >= MAX_PENDING_CHARGES_PER_SUBSCRIPTION) {
      throw new HTTPException(409, { message: `Sudah ada ${stillOpen.length} tagihan online yang menunggu bayar untuk layanan ini; tunggu kedaluwarsa atau bayar salah satunya` });
    }

    const expiresAt = new Date(now.getTime() + cfg.expiryMinutes * 60_000);
    const [charge] = await tx
      .insert(paymentGatewayCharges)
      .values({
        provider,
        environment: cfg.environment,
        externalId: gatewayReference(randomBytes(10).toString("hex")),
        subscriptionId: sub.id,
        customerId: sub.customerId,
        periods: input.periods,
        baseAmount: amounts.baseAmount,
        adminFee: amounts.adminFee,
        amount: amounts.totalAmount,
        providerFee: estimateProviderFee(cfg, input.channel, amounts.totalAmount),
        channel: input.channel,
        bankCode,
        status: "pending",
        dueDateAtCreation: sub.nextDueDate,
        expiresAt,
        requestSource: input.actor.requestSource ?? (input.actor.userId ? "staff" : "portal"),
        requestedBy: input.actor.userId,
      })
      .returning();
    await writeAudit(tx, input.actor, {
      action: "gateway.charge_create",
      entityType: "payment_gateway_charge",
      entityId: charge!.id,
      after: { externalId: charge!.externalId, provider, environment: cfg.environment, channel: input.channel, bankCode, periods: input.periods, amount: charge!.amount, subscriptionId: sub.id },
    });
    return { charge: charge!, reused: false, customerCode: customer.code };
  });
  if (created.reused) return checkoutResult(created.charge, true);

  const charge = created.charge;
  try {
    const provided = await adapterFor(provider).createCharge(creds, {
      externalId: charge.externalId,
      amount: charge.amount,
      channel: charge.channel,
      bankCode: charge.bankCode,
      expiresAt: charge.expiresAt,
      label: chargeLabel(created.customerCode ?? "-"),
      now,
    });
    const [updated] = await db
      .update(paymentGatewayCharges)
      .set({
        providerRef: provided.providerRef ?? null,
        qrString: provided.qrString ?? null,
        vaNumber: provided.vaNumber ?? null,
        billerCode: provided.billerCode ?? null,
        payUrl: provided.payUrl ?? null,
        bankCode: provided.bankCode ?? charge.bankCode,
        expiresAt: provided.expiresAt ?? charge.expiresAt,
      })
      .where(eq(paymentGatewayCharges.id, charge.id))
      .returning();
    return checkoutResult(updated!, false);
  } catch (e) {
    // Pesan GatewayError sudah aman (tanpa kunci). Galat lain disamarkan.
    const message = e instanceof GatewayError ? e.message : "Provider payment gateway gagal dihubungi";
    await db.update(paymentGatewayCharges).set({ status: "failed", failureReason: message.slice(0, 300) }).where(eq(paymentGatewayCharges.id, charge.id));
    console.error(`[gateway] Pembuatan tagihan ${charge.externalId} gagal: ${message}`);
    throw new HTTPException(502, { message: `Tagihan online gagal dibuat: ${message}` });
  }
}

// ---------------------------------------------------------------------------
// Memposting pembayaran dari charge
// ---------------------------------------------------------------------------

/** Waktu bayar dari provider, dijepit supaya tidak di masa depan / terlalu lampau. */
function clampPaidAt(paidAt: Date | null, now: Date): Date {
  if (!paidAt || Number.isNaN(paidAt.getTime())) return now;
  if (paidAt.getTime() > now.getTime()) return now;
  if (now.getTime() - paidAt.getTime() > 30 * 86_400_000) return now;
  return paidAt;
}

export const gatewayIdempotencyKey = (provider: string, externalId: string): string => `gateway:${provider}:${externalId}`;

function gatewayActor(provider: string, meta: { ip?: string | null; userAgent?: string | null }): PaymentActor {
  return { userId: null, label: `Payment gateway (${provider})`, staffId: null, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null };
}

interface PostChargeResult {
  result: RecordPaymentResult;
}

/**
 * Posting satu charge menjadi pembayaran (di dalam transaksi pemanggil): recordPayment + charge paid +
 * baris kas biaya admin (masuk) dan biaya provider (keluar, bila dicatat). Dipakai webhook dan tinjauan staf.
 */
async function postCharge(tx: DbOrTx, charge: ChargeRow, cfg: PaymentGatewaySettings, opts: { actor: PaymentActor; paidAt: Date; via: "webhook" | "staff_review" }): Promise<PostChargeResult> {
  const result = await recordPayment(tx, {
    subscriptionId: charge.subscriptionId,
    periods: charge.periods,
    method: "gateway",
    cashAccountId: cfg.cashAccountId,
    source: "gateway",
    idempotencyKey: gatewayIdempotencyKey(charge.provider, charge.externalId),
    actor: opts.actor,
    paidAt: opts.paidAt,
    notes: `Pembayaran online ${charge.channel === "qris" ? "QRIS" : `VA ${charge.bankCode ?? ""}`.trim()} (${charge.externalId})`,
  });
  const payment = result.payment;
  // Nominal pembayaran harus sama dengan tagihan dasar charge (harga paket bisa berubah antara checkout dan bayar)
  if (!result.replayed && payment.amount !== charge.baseAmount) {
    throw new HTTPException(409, { message: `Harga paket berubah sejak checkout (tagihan ${charge.baseAmount}, sekarang ${payment.amount})` });
  }

  const txDate = todayLocal(opts.paidAt);
  const accountId = payment.cashAccountId;
  if (!result.replayed && accountId) {
    const accountName = (await tx.select({ name: cashAccounts.name }).from(cashAccounts).where(eq(cashAccounts.id, accountId)))[0]?.name ?? "-";
    if (charge.adminFee > 0) {
      const [row] = await tx
        .insert(cashTransactions)
        .values({
          accountId,
          direction: "in",
          amount: charge.adminFee,
          txDate,
          categoryId: await systemCategoryId(tx, "gateway_admin_fee"),
          description: `Biaya admin pembayaran online ${payment.code}`,
          refType: "gateway_charge",
          refId: charge.id,
          customerId: charge.customerId,
          picLabel: opts.actor.label,
          createdBy: opts.actor.userId,
        })
        .returning();
      await writeAudit(tx, opts.actor, { action: "cash_transaction.create", entityType: "cash_transaction", entityId: row!.id, after: { ...row, accountName } });
    }
    if (charge.providerFee > 0) {
      const [row] = await tx
        .insert(cashTransactions)
        .values({
          accountId,
          direction: "out",
          amount: charge.providerFee,
          txDate,
          categoryId: await systemCategoryId(tx, "gateway_fee"),
          description: `Biaya payment gateway (perkiraan) ${payment.code}`,
          refType: "gateway_charge",
          refId: charge.id,
          customerId: charge.customerId,
          picLabel: opts.actor.label,
          createdBy: opts.actor.userId,
        })
        .returning();
      await writeAudit(tx, opts.actor, { action: "cash_transaction.create", entityType: "cash_transaction", entityId: row!.id, after: { ...row, accountName } });
    }
  }

  await tx
    .update(paymentGatewayCharges)
    .set({ status: "paid", paymentId: payment.id, paidAt: opts.paidAt, reviewReason: null, failureReason: null })
    .where(eq(paymentGatewayCharges.id, charge.id));
  await writeAudit(tx, opts.actor, {
    action: "gateway.charge_paid",
    entityType: "payment_gateway_charge",
    entityId: charge.id,
    before: { status: charge.status },
    after: { status: "paid", paymentId: payment.id, paymentCode: payment.code, amount: charge.amount, via: opts.via },
  });
  return { result };
}

/** Panggil SETELAH transaksi posting commit: buka isolir (antrean) + pesan konfirmasi WhatsApp. Tidak pernah melempar. */
export async function afterGatewayPaymentCommitted(result: RecordPaymentResult, actorUserId: string | null): Promise<void> {
  if (result.replayed) return;
  await afterPaymentCommitted(result, actorUserId);
  try {
    await sendPaymentConfirmation(null, result.payment.id);
  } catch (e) {
    console.error(formatErrorForLog(`[gateway] Pesan konfirmasi pembayaran ${result.payment.code} gagal dibuat`, e));
  }
}

/** Ada pembayaran sah lain untuk layanan ini sejak checkout dibuat (kasir/PSB/gateway lain)? */
async function periodPaidSinceCheckout(tx: DbOrTx, charge: ChargeRow): Promise<boolean> {
  const [row] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.subscriptionId, charge.subscriptionId), isNull(payments.voidedAt), gt(payments.createdAt, charge.createdAt)))
    .limit(1);
  return Boolean(row);
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

export interface WebhookMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export type WebhookResponse = { status: 200 | 400 | 401 | 404 | 503; body: Record<string, unknown> };

export function isGatewayProvider(value: string): value is ActiveGatewayProvider {
  return (ACTIVE_GATEWAY_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Proses satu webhook. Selalu memverifikasi tanda tangan dengan SEMUA kunci tersimpan provider itu
 * (konstan-waktu); lingkungan yang cocok menentukan apakah notifikasi sah untuk charge-nya.
 * Idempoten: event yang sama (eventId per provider) tidak diproses dua kali, dan satu charge tidak
 * pernah menghasilkan dua pembayaran (kunci idempoten gateway:<provider>:<externalId> + kunci baris).
 */
export async function handleGatewayWebhook(providerParam: string, raw: Uint8Array, header: HeaderGetter, meta: WebhookMeta = {}): Promise<WebhookResponse> {
  if (!isGatewayProvider(providerParam)) return { status: 404, body: { error: "Provider tidak dikenal" } };
  const provider = providerParam;
  const candidates = await loadCandidateCredentials(provider);
  const verified = adapterFor(provider).verifyWebhook(raw, header, candidates);
  if (!verified.ok) {
    if (verified.reason === "no_credentials") return { status: 503, body: { error: "Webhook belum dikonfigurasi" } };
    if (verified.reason === "bad_payload") return { status: 400, body: { error: verified.message } };
    return { status: 401, body: { error: "Tanda tangan webhook tidak valid" } };
  }
  const notice = verified.notification;
  if (notice.status === "ignored") return { status: 200, body: { ok: true, result: "ignored" } };

  const cfg = await getGatewaySettings();
  const outcome = await db.transaction(async (tx) => {
    const [event] = await tx
      .insert(paymentGatewayEvents)
      .values({
        provider,
        eventId: notice.eventId.slice(0, 200),
        externalId: notice.externalId.slice(0, 200),
        payloadHash: sha256Hex(raw),
        summary: { rawStatus: notice.rawStatus, amount: notice.amount, status: notice.status },
        result: "pending",
      })
      .onConflictDoNothing({ target: [paymentGatewayEvents.provider, paymentGatewayEvents.eventId] })
      .returning({ id: paymentGatewayEvents.id });
    if (!event) return { result: "duplicate" as const, posted: null };

    const finish = async (result: string, chargeId: string | null, detail: string | null = null) => {
      await tx.update(paymentGatewayEvents).set({ result, chargeId, detail }).where(eq(paymentGatewayEvents.id, event.id));
    };

    const [charge] = await tx
      .select()
      .from(paymentGatewayCharges)
      .where(and(eq(paymentGatewayCharges.provider, provider), eq(paymentGatewayCharges.externalId, notice.externalId)))
      .for("update");
    if (!charge) {
      await finish("unknown_charge", null, "Referensi tidak dikenal");
      return { result: "unknown_charge" as const, posted: null };
    }

    if (notice.status === "expired" || notice.status === "failed") {
      const next = nextStatusAfterNotice(charge.status, notice.status);
      if (!next) {
        await finish("ignored", charge.id, `Charge sudah ${charge.status}`);
        return { result: "ignored" as const, posted: null };
      }
      await tx.update(paymentGatewayCharges).set({ status: next, failureReason: notice.status === "failed" ? `Provider melaporkan ${notice.rawStatus}` : null }).where(eq(paymentGatewayCharges.id, charge.id));
      await writeAudit(tx, gatewayActor(provider, meta), { action: `gateway.charge_${next}`, entityType: "payment_gateway_charge", entityId: charge.id, before: { status: charge.status }, after: { status: next, rawStatus: notice.rawStatus } });
      await finish(next, charge.id);
      return { result: next, posted: null };
    }
    if (notice.status === "pending") {
      await finish("pending", charge.id);
      return { result: "pending" as const, posted: null };
    }

    // status "paid"
    const decision = decideSettlement({
      charge: { status: charge.status as ChargeStatus, amount: charge.amount },
      notifiedAmount: notice.amount,
      periodPaidElsewhere: charge.status === "paid" || charge.status === "review" ? false : await periodPaidSinceCheckout(tx, charge),
      environmentMatches: verified.environment === charge.environment,
    });
    if (decision.action === "ignore") {
      await finish(decision.result, charge.id);
      return { result: decision.result, posted: null };
    }
    if (decision.action === "review") {
      await holdForReview(tx, charge, decision.reason, gatewayActor(provider, meta), notice);
      await finish("review", charge.id, decision.reason);
      return { result: "review" as const, posted: null };
    }

    const paidAt = clampPaidAt(notice.paidAt, new Date());
    try {
      // Savepoint: kegagalan aturan bisnis (layanan berhenti, akun kas nonaktif) tidak menggagalkan pencatatan event
      const posted = await tx.transaction((sp) => postCharge(sp, charge, cfg, { actor: gatewayActor(provider, meta), paidAt, via: "webhook" }));
      await finish("paid", charge.id);
      return { result: "paid" as const, posted: posted.result };
    } catch (e) {
      if (!(e instanceof HTTPException)) throw e;
      await holdForReview(tx, charge, "post_failed", gatewayActor(provider, meta), notice, e.message);
      await finish("review", charge.id, `post_failed: ${e.message}`.slice(0, 300));
      return { result: "review" as const, posted: null };
    }
  });

  if (outcome.posted) await afterGatewayPaymentCommitted(outcome.posted, null);
  return { status: 200, body: { ok: true, result: outcome.result } };
}

async function holdForReview(tx: DbOrTx, charge: ChargeRow, reason: ReviewReason, actor: AuditActor, notice: Pick<NormalizedNotification, "amount" | "rawStatus" | "paidAt">, detail?: string): Promise<void> {
  await tx
    .update(paymentGatewayCharges)
    .set({ status: "review", reviewReason: reason, paidAt: notice.paidAt ?? new Date(), failureReason: detail ? detail.slice(0, 300) : null })
    .where(eq(paymentGatewayCharges.id, charge.id));
  await writeAudit(tx, actor, {
    action: "gateway.charge_review",
    entityType: "payment_gateway_charge",
    entityId: charge.id,
    before: { status: charge.status },
    after: { status: "review", reason, expectedAmount: charge.amount, notifiedAmount: notice.amount },
  });
}

// ---------------------------------------------------------------------------
// Tinjauan staf
// ---------------------------------------------------------------------------

/** Alasan yang boleh diposting staf setelah ditinjau (nominal berbeda / lingkungan salah tidak boleh). */
export const POSTABLE_REVIEW_REASONS: readonly ReviewReason[] = ["poll_paid", "period_paid", "post_failed"];

export async function resolveChargePost(chargeId: string, actor: PaymentActor): Promise<RecordPaymentResult> {
  const [head] = await db.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.id, chargeId));
  if (!head) throw new HTTPException(404, { message: "Tagihan online tidak ditemukan" });
  if (head.status !== "review" || head.resolvedAt) throw new HTTPException(409, { message: "Tagihan ini tidak sedang menunggu tinjauan" });
  if (!head.reviewReason || !POSTABLE_REVIEW_REASONS.includes(head.reviewReason)) {
    throw new HTTPException(409, { message: "Tagihan dengan nominal/lingkungan berbeda tidak bisa diposting; tutup dengan catatan pengembalian dana" });
  }
  const cfg = await getGatewaySettings();
  let paidAt = clampPaidAt(head.paidAt, new Date());

  // Laporan lunas dari pengecekan status: periksa ulang ke provider sebelum memposting uang
  if (head.reviewReason === "poll_paid") {
    if (head.provider === "simulator") throw new HTTPException(409, { message: "Simulator tidak mendukung pengecekan status" });
    const creds = await loadGatewayCredentials(head.provider, head.environment);
    const adapter = adapterFor(head.provider);
    if (!creds?.apiKey || !adapter.getStatus) throw new HTTPException(409, { message: "Kunci API provider tidak tersedia untuk verifikasi" });
    let status;
    try {
      status = await adapter.getStatus(creds, { externalId: head.externalId, providerRef: head.providerRef, channel: head.channel });
    } catch (e) {
      throw new HTTPException(502, { message: `Verifikasi ke provider gagal: ${e instanceof GatewayError ? e.message : "provider tidak terjangkau"}` });
    }
    if (status.status !== "paid") throw new HTTPException(409, { message: "Provider belum melaporkan lunas; tagihan tidak diposting" });
    if (status.amount !== head.amount) throw new HTTPException(409, { message: "Nominal di provider berbeda dengan tagihan; tidak diposting" });
    paidAt = clampPaidAt(status.paidAt, new Date());
  }

  const posted = await db.transaction(async (tx) => {
    const [charge] = await tx.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.id, chargeId)).for("update");
    if (!charge || charge.status !== "review" || charge.resolvedAt) throw new HTTPException(409, { message: "Tagihan ini sudah ditangani" });
    const out = await postCharge(tx, charge, cfg, { actor, paidAt, via: "staff_review" });
    await tx
      .update(paymentGatewayCharges)
      .set({ resolvedAt: new Date(), resolvedBy: actor.userId, resolutionNote: "Diposting staf setelah tinjauan" })
      .where(eq(paymentGatewayCharges.id, chargeId));
    return out.result;
  });
  await afterGatewayPaymentCommitted(posted, actor.userId);
  return posted;
}

/** Tutup tagihan tinjauan tanpa memposting (mis. dana dikembalikan manual ke pelanggan). */
export async function dismissCharge(chargeId: string, note: string, actor: AuditActor): Promise<ChargeRow> {
  return db.transaction(async (tx) => {
    const [charge] = await tx.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.id, chargeId)).for("update");
    if (!charge) throw new HTTPException(404, { message: "Tagihan online tidak ditemukan" });
    if (charge.status !== "review" || charge.resolvedAt) throw new HTTPException(409, { message: "Tagihan ini tidak sedang menunggu tinjauan" });
    const [updated] = await tx
      .update(paymentGatewayCharges)
      .set({ status: "failed", resolvedAt: new Date(), resolvedBy: actor.userId, resolutionNote: note, failureReason: "Ditutup staf tanpa posting" })
      .where(eq(paymentGatewayCharges.id, chargeId))
      .returning();
    await writeAudit(tx, actor, {
      action: "gateway.charge_dismiss",
      entityType: "payment_gateway_charge",
      entityId: chargeId,
      before: { status: "review", reason: charge.reviewReason },
      after: { status: "failed", note },
    });
    return updated!;
  });
}

// ---------------------------------------------------------------------------
// Simulator
// ---------------------------------------------------------------------------

/**
 * Simulasikan pembayaran charge simulator: membuat webhook bertanda tangan HMAC lalu memprosesnya lewat
 * jalur yang SAMA dengan webhook sungguhan (verifikasi, dedupe, posting). Untuk demo dan uji manual.
 */
export async function simulateGatewayPayment(chargeId: string, opts: { amount?: number; eventId?: string }, meta: WebhookMeta): Promise<WebhookResponse> {
  const [charge] = await db.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.id, chargeId));
  if (!charge) throw new HTTPException(404, { message: "Tagihan online tidak ditemukan" });
  if (charge.provider !== "simulator") throw new HTTPException(409, { message: "Hanya tagihan simulator yang bisa disimulasikan" });
  if (charge.environment !== "sandbox") throw new HTTPException(409, { message: "Simulasi hanya untuk tagihan sandbox, bukan production" });
  const secret = await ensureSimulatorSecret(charge.environment);
  const { body, signature } = buildSimulatorWebhook(
    { eventId: opts.eventId ?? `sim-${randomBytes(8).toString("hex")}`, externalId: charge.externalId, status: "paid", amount: opts.amount ?? charge.amount, paidAt: new Date() },
    secret,
  );
  return handleGatewayWebhook("simulator", new TextEncoder().encode(body), (name) => (name.toLowerCase() === SIMULATOR_SIGNATURE_HEADER ? signature : undefined), meta);
}

/** Jumlah baris tinjauan terbuka (lencana menu). */
export async function reviewCounts(): Promise<{ review: number; unknownEvents: number; pending: number }> {
  const [row] = await db.execute<{ review: number; unknown_events: number; pending: number }>(sql`
    select
      (select count(*)::int from payment_gateway_charges where status = 'review' and resolved_at is null) as review,
      (select count(*)::int from payment_gateway_events where result = 'unknown_charge' and resolved_at is null) as unknown_events,
      (select count(*)::int from payment_gateway_charges where status = 'pending' and expires_at > now()) as pending`).then((r) => r.rows);
  return { review: row?.review ?? 0, unknownEvents: row?.unknown_events ?? 0, pending: row?.pending ?? 0 };
}
