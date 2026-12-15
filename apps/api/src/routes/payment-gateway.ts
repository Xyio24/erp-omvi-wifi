/**
 * Pembayaran online QRIS / virtual account (/api/payment-gateway). Menu: Keuangan › Pembayaran Online.
 *
 * Hak akses:
 * - Kasir & admin: lihat daftar, buat checkout untuk pelanggan, cek tagihan menunggu bayar.
 * - Admin: tinjauan (posting / tutup), rekonsiliasi, simulasi pembayaran (provider simulator), konfigurasi.
 * - Owner & super admin: menyimpan kunci API (write-only; tidak pernah dikembalikan).
 * Webhook penerima notifikasi provider ada di routes/webhooks.ts (publik, diverifikasi tanda tangan).
 */
import {
  ACTIVE_GATEWAY_PROVIDERS,
  addDays,
  CHARGE_STATUSES,
  escapeLikePattern,
  GATEWAY_CHANNELS,
  GATEWAY_ENVIRONMENTS,
  GATEWAY_MAX_PERIODS,
  gatewayKeyIssue,
  REAL_GATEWAY_PROVIDERS,
  startOfLocalDay,
  BUSINESS_TIMEZONE,
  todayLocal,
  type ActiveGatewayProvider,
  type GatewayEnvironment,
} from "@omvi/core";
import { and, desc, eq, gte, ilike, isNull, lt, or, sql, type SQL } from "@omvi/db";
import { customers, payments, paymentGatewayCharges, paymentGatewayCredentials, paymentGatewayEvents, paymentGatewayReconciliations, subscriptions } from "@omvi/db/schema";
import { runReconciliation } from "@omvi/payment-gateway/jobs";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit, auditActor } from "../lib/audit";
import { createSecretBox } from "../lib/secrets";
import { env } from "../env";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import {
  createGatewayCheckout,
  dismissCharge,
  getGatewaySettings,
  getGatewaySettingsPublic,
  resolveChargePost,
  reviewCounts,
  simulateGatewayPayment,
} from "../services/payment-gateway";
import { paymentActor } from "../services/payments";
import type { AuthedEnv } from "../types";
import { clientIp } from "../lib/request-ip";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

const canView = requireRole("kasir", "admin");
const canReview = requireRole("admin");
/** Kunci API: hanya owner & super admin (requireRole tanpa role = hanya role super). */
const canKeys = requireRole();

const localDate = z.iso.date("Tanggal tidak valid (YYYY-MM-DD)");

const CheckoutInput = z
  .object({
    subscriptionId: z.uuid("Layanan wajib dipilih"),
    periods: z.number().int("Jumlah periode harus bilangan bulat").min(1, "Minimal 1 periode").max(GATEWAY_MAX_PERIODS, `Maksimal ${GATEWAY_MAX_PERIODS} periode`).default(1),
    channel: z.enum(GATEWAY_CHANNELS, "Kanal tidak dikenal"),
    bankCode: z.string().trim().toUpperCase().max(20).nullish(),
  })
  .superRefine((d, ctx) => {
    if (d.channel === "va" && !d.bankCode) ctx.addIssue({ code: "custom", path: ["bankCode"], message: "Bank virtual account wajib dipilih" });
  });

const ListQuery = z
  .object({
    status: z.enum(CHARGE_STATUSES).optional(),
    provider: z.enum(ACTIVE_GATEWAY_PROVIDERS).optional(),
    channel: z.enum(GATEWAY_CHANNELS).optional(),
    from: localDate.optional(),
    to: localDate.optional(),
    customerId: z.uuid().optional(),
    subscriptionId: z.uuid().optional(),
    q: z.string().trim().max(80).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to, { message: "Tanggal awal harus sebelum tanggal akhir", path: ["to"] });

const CredentialsInput = z
  .object({
    provider: z.enum(REAL_GATEWAY_PROVIDERS, "Provider tidak dikenal"),
    environment: z.enum(GATEWAY_ENVIRONMENTS, "Lingkungan tidak dikenal"),
    /** Server Key (Midtrans) / Secret Key (Xendit). Kosong = tidak diubah. */
    apiKey: z.string().trim().min(1).max(300).optional(),
    /** Callback token Xendit. Kosong = tidak diubah. */
    webhookSecret: z.string().trim().min(8, "Callback token minimal 8 karakter").max(300).optional(),
    /** Hapus semua kunci provider & lingkungan ini. */
    clear: z.boolean().default(false),
  })
  .superRefine((d, ctx) => {
    if (!d.clear && d.apiKey === undefined && d.webhookSecret === undefined) {
      ctx.addIssue({ code: "custom", path: ["apiKey"], message: "Isi kunci yang akan disimpan" });
    }
    if (d.apiKey !== undefined && !d.clear) {
      const issue = gatewayKeyIssue(d.provider, d.environment, d.apiKey);
      if (issue) ctx.addIssue({ code: "custom", path: ["apiKey"], message: issue });
    }
    if (d.webhookSecret !== undefined && d.provider === "midtrans") {
      ctx.addIssue({ code: "custom", path: ["webhookSecret"], message: "Midtrans memakai Server Key untuk tanda tangan; callback token tidak dipakai" });
    }
  });

const DismissInput = z.object({ note: z.string("Catatan wajib diisi").trim().min(3, "Catatan minimal 3 karakter").max(500) });
const SimulateInput = z.object({ amount: z.number().int().min(1).max(100_000_000).optional() });
const ReconcileInput = z.object({ businessDate: localDate.optional() });

/** Charge + pelanggan + kode pembayaran. Kolom rahasia tidak ada di tabel charge. */
const chargeColumns = {
  id: paymentGatewayCharges.id,
  provider: paymentGatewayCharges.provider,
  environment: paymentGatewayCharges.environment,
  externalId: paymentGatewayCharges.externalId,
  subscriptionId: paymentGatewayCharges.subscriptionId,
  customerId: paymentGatewayCharges.customerId,
  customerCode: customers.code,
  customerName: customers.name,
  pppoeUsername: subscriptions.pppoeUsername,
  periods: paymentGatewayCharges.periods,
  baseAmount: paymentGatewayCharges.baseAmount,
  adminFee: paymentGatewayCharges.adminFee,
  amount: paymentGatewayCharges.amount,
  providerFee: paymentGatewayCharges.providerFee,
  channel: paymentGatewayCharges.channel,
  bankCode: paymentGatewayCharges.bankCode,
  status: paymentGatewayCharges.status,
  reviewReason: paymentGatewayCharges.reviewReason,
  qrString: paymentGatewayCharges.qrString,
  vaNumber: paymentGatewayCharges.vaNumber,
  billerCode: paymentGatewayCharges.billerCode,
  payUrl: paymentGatewayCharges.payUrl,
  expiresAt: paymentGatewayCharges.expiresAt,
  paidAt: paymentGatewayCharges.paidAt,
  paymentId: paymentGatewayCharges.paymentId,
  paymentCode: payments.code,
  requestSource: paymentGatewayCharges.requestSource,
  failureReason: paymentGatewayCharges.failureReason,
  resolvedAt: paymentGatewayCharges.resolvedAt,
  resolutionNote: paymentGatewayCharges.resolutionNote,
  createdAt: paymentGatewayCharges.createdAt,
};

function chargesQuery() {
  return db
    .select(chargeColumns)
    .from(paymentGatewayCharges)
    .innerJoin(customers, eq(customers.id, paymentGatewayCharges.customerId))
    .innerJoin(subscriptions, eq(subscriptions.id, paymentGatewayCharges.subscriptionId))
    .leftJoin(payments, eq(payments.id, paymentGatewayCharges.paymentId))
    .$dynamic();
}

async function loadCharge(id: string) {
  const [row] = await chargesQuery().where(eq(paymentGatewayCharges.id, id));
  if (!row) throw new HTTPException(404, { message: "Tagihan online tidak ditemukan" });
  return row;
}

/** Status kunci per provider & lingkungan: hanya boolean, tidak pernah isinya. */
async function credentialStatus() {
  const rows = await db.select().from(paymentGatewayCredentials);
  const out: Record<string, { hasApiKey: boolean; hasWebhookSecret: boolean; updatedAt: Date | null }> = {};
  for (const provider of REAL_GATEWAY_PROVIDERS) {
    for (const environment of GATEWAY_ENVIRONMENTS) {
      const row = rows.find((r) => r.provider === provider && r.environment === environment);
      out[`${provider}:${environment}`] = { hasApiKey: Boolean(row?.apiKeyEnc), hasWebhookSecret: Boolean(row?.webhookSecretEnc), updatedAt: row?.updatedAt ?? null };
    }
  }
  return out;
}

export const paymentGatewayRoutes = new Hono<AuthedEnv>()
  /** Kanal & bank yang tersedia (kasir: tombol "Buat QR/VA"). */
  .get("/public-settings", canView, async (c) => c.json(await getGatewaySettingsPublic()))

  /** Konfigurasi & status kunci (boolean) + jalur webhook untuk dipasang di dashboard provider. */
  .get("/config", canReview, async (c) => {
    const settings = await getGatewaySettings();
    return c.json({
      settings,
      public: await getGatewaySettingsPublic(),
      credentials: await credentialStatus(),
      webhookPaths: Object.fromEntries(ACTIVE_GATEWAY_PROVIDERS.map((p) => [p, `/api/webhooks/payments/${p}`])),
    });
  })

  /** Simpan / hapus kunci API (write-only, terenkripsi). Hanya owner & super admin. */
  .put("/credentials", canKeys, v("json", CredentialsInput), async (c) => {
    const input = c.req.valid("json");
    const user = c.get("user");
    const provider = input.provider as ActiveGatewayProvider;
    const environment = input.environment as GatewayEnvironment;
    await db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(paymentGatewayCredentials)
        .where(and(eq(paymentGatewayCredentials.provider, provider), eq(paymentGatewayCredentials.environment, environment)))
        .for("update");
      if (input.clear) {
        if (before) await tx.delete(paymentGatewayCredentials).where(eq(paymentGatewayCredentials.id, before.id));
      } else {
        const set = {
          ...(input.apiKey !== undefined ? { apiKeyEnc: box.encrypt(input.apiKey) } : {}),
          ...(input.webhookSecret !== undefined ? { webhookSecretEnc: box.encrypt(input.webhookSecret) } : {}),
          updatedBy: user.id,
          updatedAt: new Date(),
        };
        await tx
          .insert(paymentGatewayCredentials)
          .values({ provider, environment, ...set })
          .onConflictDoUpdate({ target: [paymentGatewayCredentials.provider, paymentGatewayCredentials.environment], set });
      }
      // Audit hanya mencatat penanda (tidak ada nilai kunci)
      await audit(c, tx, {
        action: input.clear ? "gateway.credentials_clear" : "gateway.credentials_set",
        entityType: "payment_gateway_credentials",
        entityId: `${provider}:${environment}`,
        before: { hasApiKey: Boolean(before?.apiKeyEnc), hasWebhookSecret: Boolean(before?.webhookSecretEnc) },
        after: input.clear ? { hasApiKey: false, hasWebhookSecret: false } : { apiKeyChanged: input.apiKey !== undefined, webhookSecretChanged: input.webhookSecret !== undefined },
      });
    });
    return c.json({ credentials: await credentialStatus() });
  })

  /** Jumlah tagihan menunggu / perlu ditinjau (lencana). */
  .get("/summary", canView, async (c) => c.json(await reviewCounts()))

  /** Tagihan online yang masih menunggu bayar untuk satu layanan (peringatan di halaman kasir). */
  .get("/pending", canView, v("query", z.object({ subscriptionId: z.uuid() })), async (c) => {
    const { subscriptionId } = c.req.valid("query");
    const rows = await chargesQuery()
      .where(and(eq(paymentGatewayCharges.subscriptionId, subscriptionId), eq(paymentGatewayCharges.status, "pending"), sql`${paymentGatewayCharges.expiresAt} > now()`))
      .orderBy(desc(paymentGatewayCharges.createdAt));
    return c.json({ items: rows });
  })

  .get("/charges", canView, v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const base: SQL[] = [];
    if (f.provider) base.push(eq(paymentGatewayCharges.provider, f.provider));
    if (f.channel) base.push(eq(paymentGatewayCharges.channel, f.channel));
    if (f.customerId) base.push(eq(paymentGatewayCharges.customerId, f.customerId));
    if (f.subscriptionId) base.push(eq(paymentGatewayCharges.subscriptionId, f.subscriptionId));
    if (f.from) base.push(gte(paymentGatewayCharges.createdAt, startOfLocalDay(f.from, BUSINESS_TIMEZONE)));
    if (f.to) base.push(lt(paymentGatewayCharges.createdAt, startOfLocalDay(addDays(f.to, 1), BUSINESS_TIMEZONE)));
    if (f.q) {
      const like = `%${escapeLikePattern(f.q)}%`;
      base.push(or(ilike(paymentGatewayCharges.externalId, like), ilike(customers.code, like), ilike(customers.name, like), ilike(paymentGatewayCharges.vaNumber, like))!);
    }
    const where = and(...base, f.status ? eq(paymentGatewayCharges.status, f.status) : undefined);
    const [items, [count], byStatus] = await Promise.all([
      chargesQuery()
        .where(where)
        .orderBy(desc(paymentGatewayCharges.createdAt))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(paymentGatewayCharges)
        .innerJoin(customers, eq(customers.id, paymentGatewayCharges.customerId))
        .where(where),
      db
        .select({ status: paymentGatewayCharges.status, count: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${paymentGatewayCharges.amount}), 0)::float8` })
        .from(paymentGatewayCharges)
        .innerJoin(customers, eq(customers.id, paymentGatewayCharges.customerId))
        .where(and(...base))
        .groupBy(paymentGatewayCharges.status),
    ]);
    return c.json({ items, total: count?.total ?? 0, page: f.page, pageSize: f.pageSize, byStatus });
  })

  .get("/charges/:id", canView, v("param", uuidParam), async (c) => c.json(await loadCharge(c.req.valid("param").id)))

  /** Staf membuat QR/VA untuk pelanggan (disalin & dikirim manual). */
  .post("/checkout", canView, v("json", CheckoutInput), async (c) => {
    const input = c.req.valid("json");
    const result = await createGatewayCheckout({
      subscriptionId: input.subscriptionId,
      periods: input.periods,
      channel: input.channel,
      bankCode: input.bankCode ?? null,
      actor: { ...auditActor(c), requestSource: "staff" },
    });
    return c.json({ checkout: result, charge: await loadCharge(result.checkoutId) }, result.reused ? 200 : 201);
  })

  /** Antrean tinjauan: tagihan ditahan + notifikasi untuk referensi yang tidak dikenal. */
  .get("/review", canView, async (c) => {
    const [charges, events] = await Promise.all([
      chargesQuery()
        .where(and(eq(paymentGatewayCharges.status, "review"), isNull(paymentGatewayCharges.resolvedAt)))
        .orderBy(desc(paymentGatewayCharges.createdAt))
        .limit(200),
      db
        .select({
          id: paymentGatewayEvents.id,
          provider: paymentGatewayEvents.provider,
          eventId: paymentGatewayEvents.eventId,
          externalId: paymentGatewayEvents.externalId,
          summary: paymentGatewayEvents.summary,
          detail: paymentGatewayEvents.detail,
          receivedAt: paymentGatewayEvents.receivedAt,
        })
        .from(paymentGatewayEvents)
        .where(and(eq(paymentGatewayEvents.result, "unknown_charge"), isNull(paymentGatewayEvents.resolvedAt)))
        .orderBy(desc(paymentGatewayEvents.receivedAt))
        .limit(100),
    ]);
    return c.json({ charges, unknownEvents: events });
  })

  /** Posting tagihan tinjauan menjadi pembayaran (setelah dicek staf). */
  .post("/charges/:id/post", canReview, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const result = await resolveChargePost(id, paymentActor(c));
    return c.json({ charge: await loadCharge(id), paymentId: result.payment.id, paymentCode: result.payment.code });
  })

  /** Tutup tagihan tinjauan tanpa posting (mis. dana dikembalikan manual). */
  .post("/charges/:id/dismiss", canReview, v("param", uuidParam), v("json", DismissInput), async (c) => {
    const { id } = c.req.valid("param");
    await dismissCharge(id, c.req.valid("json").note, auditActor(c));
    return c.json(await loadCharge(id));
  })

  /** Tandai notifikasi tak dikenal sebagai sudah ditangani. */
  .post("/events/:id/resolve", canReview, v("param", uuidParam), v("json", DismissInput), async (c) => {
    const { id } = c.req.valid("param");
    const { note } = c.req.valid("json");
    const user = c.get("user");
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(paymentGatewayEvents).where(eq(paymentGatewayEvents.id, id)).for("update");
      if (!row || row.result !== "unknown_charge") throw new HTTPException(404, { message: "Notifikasi tidak ditemukan" });
      if (row.resolvedAt) throw new HTTPException(409, { message: "Notifikasi ini sudah ditangani" });
      await tx.update(paymentGatewayEvents).set({ resolvedAt: new Date(), resolvedBy: user.id, detail: note }).where(eq(paymentGatewayEvents.id, id));
      await audit(c, tx, { action: "gateway.event_resolve", entityType: "payment_gateway_event", entityId: id, after: { externalId: row.externalId, note } });
    });
    return c.json({ ok: true });
  })

  /** Simulasikan pembayaran (hanya tagihan provider simulator): lewat jalur webhook yang sama. */
  .post("/charges/:id/simulate", canReview, v("param", uuidParam), v("json", SimulateInput), async (c) => {
    const { id } = c.req.valid("param");
    const { amount } = c.req.valid("json");
    const res = await simulateGatewayPayment(id, { amount }, { ip: clientIp(c), userAgent: c.req.header("user-agent") ?? null });
    if (res.status !== 200) throw new HTTPException(409, { message: String(res.body.error ?? "Simulasi gagal") });
    return c.json({ result: res.body.result, charge: await loadCharge(id) });
  })

  /** Riwayat rekonsiliasi harian. */
  .get("/reconciliations", canReview, async (c) => {
    const rows = await db.select().from(paymentGatewayReconciliations).orderBy(desc(paymentGatewayReconciliations.startedAt)).limit(30);
    return c.json({ items: rows.map(({ findings, ...r }) => ({ ...r, findingCount: findings.length })) });
  })

  .get("/reconciliations/:id", canReview, v("param", uuidParam), async (c) => {
    const [row] = await db.select().from(paymentGatewayReconciliations).where(eq(paymentGatewayReconciliations.id, c.req.valid("param").id));
    if (!row) throw new HTTPException(404, { message: "Rekonsiliasi tidak ditemukan" });
    return c.json(row);
  })

  /** Jalankan rekonsiliasi sekarang untuk satu tanggal bisnis (bawaan hari ini). */
  .post("/reconciliations/run", canReview, v("json", ReconcileInput), async (c) => {
    const { businessDate } = c.req.valid("json");
    const date = businessDate ?? todayLocal();
    if (date > todayLocal()) throw new HTTPException(400, { message: "Tanggal tidak boleh di masa depan" });
    const outcome = await runReconciliation(db, { businessDate: date, trigger: "manual", requestedBy: c.get("user").id });
    await db.transaction((tx) => audit(c, tx, { action: "gateway.reconcile_run", entityType: "payment_gateway_reconciliation", entityId: outcome.id, after: { businessDate: date, ...outcome.summary } }));
    const [row] = outcome.id ? await db.select().from(paymentGatewayReconciliations).where(eq(paymentGatewayReconciliations.id, outcome.id)) : [];
    return c.json(row ?? null, 201);
  });
