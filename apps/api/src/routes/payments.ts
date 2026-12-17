/**
 * Kasir & pembayaran (menggantikan sheet "Kasir Pembayaran" dan "LOG Payment").
 *
 * Hak akses:
 * - Kasir & admin: cari pelanggan, pratinjau, catat pembayaran, riwayat, kuitansi, rekap setoran.
 * - Nominal manual: hanya admin (dengan alasan).
 * - Batalkan pembayaran: hanya admin. Owner & super admin selalu boleh.
 * - Teknisi, sales & NOC tidak punya akses.
 *
 * POST /api/payments wajib membawa header Idempotency-Key (UUID dari klien per percobaan bayar):
 * klik ganda atau kirim ulang dengan kunci yang sama mengembalikan pembayaran pertama.
 */
import {
  addDays,
  BUSINESS_TIMEZONE,
  daysOverdue,
  escapeLikePattern,
  MAX_PAYMENT_AMOUNT,
  MAX_PAYMENT_PERIODS,
  PAYMENT_METHODS,
  paymentBlockedReason,
  phoneSearchDigits,
  planPayment,
  startOfLocalDay,
  subscriptionDueState,
  todayLocal,
  voidBlockedReason,
  type LocalDate,
  type PaymentMethod,
  type SubscriptionStatus,
} from "@omvi/core";
import { and, asc, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql, type SQL } from "@omvi/db";
import { cashAccounts, customers, messageOutbox, packages, payments, staff, subscriptions } from "@omvi/db/schema";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { auditActor } from "../lib/audit";
import { uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import {
  afterPaymentCommitted,
  afterVoidCommitted,
  paymentActor,
  recordPayment,
  sendPaymentConfirmation,
  voidPayment,
} from "../services/payments";
import { companyLogoUrl } from "../services/company-logo";
import { toPublicMessage } from "../services/messages";
import type { AuthedEnv, StaffRole } from "../types";
import { getSetting, getSettingOrDefault } from "./settings";

/** Role modul kasir (owner & super admin selalu boleh). */
export const CASHIER_ROLES: readonly StaffRole[] = ["kasir", "admin"];
const canCashier = requireRole(...CASHIER_ROLES);
const canVoid = requireRole("admin");

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

const localDate = z.iso.date("Tanggal tidak valid (YYYY-MM-DD)");

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const periodsSchema = z
  .number("Jumlah periode wajib diisi")
  .int("Jumlah periode harus bilangan bulat")
  .min(1, "Minimal 1 periode")
  .max(MAX_PAYMENT_PERIODS, `Maksimal ${MAX_PAYMENT_PERIODS} periode`)
  .default(1);

const PreviewInput = z.object({
  subscriptionId: z.uuid("Layanan wajib dipilih"),
  periods: periodsSchema,
});

const CreateInput = z
  .object({
    subscriptionId: z.uuid("Layanan wajib dipilih"),
    periods: periodsSchema,
    /** Kasir hanya mencatat tunai / transfer; "gateway" khusus integrasi payment gateway. */
    method: z.enum(["cash", "transfer"], "Metode bayar tidak dikenal"),
    cashAccountId: z.uuid("Akun kas tidak valid").nullish(),
    proofDate: localDate.nullish(),
    notes: optText(500),
    /** Nominal manual (hanya admin). Kosong = harga paket x periode. */
    amount: z
      .number()
      .int("Nominal harus bilangan bulat")
      .min(1, "Nominal minimal Rp 1")
      .max(MAX_PAYMENT_AMOUNT, "Nominal terlalu besar")
      .nullish(),
    amountReason: optText(300),
    /** Buat pesan WhatsApp KONFIRMASI_BAYAR setelah tersimpan (default ya). */
    sendWhatsapp: z.boolean().default(true),
  })
  .superRefine((d, ctx) => {
    if (d.method === "transfer" && !d.cashAccountId) {
      ctx.addIssue({ code: "custom", path: ["cashAccountId"], message: "Rekening tujuan wajib dipilih untuk transfer" });
    }
    if (d.method === "transfer" && !d.proofDate) {
      ctx.addIssue({ code: "custom", path: ["proofDate"], message: "Tanggal bukti transfer wajib diisi" });
    }
    if (d.amount !== null && d.amount !== undefined && !d.amountReason) {
      ctx.addIssue({ code: "custom", path: ["amountReason"], message: "Alasan nominal manual wajib diisi" });
    }
  });

const IdempotencyHeader = z.object({
  "idempotency-key": z
    .string("Header Idempotency-Key wajib diisi")
    .regex(/^[A-Za-z0-9_.:-]{8,128}$/, "Idempotency-Key: 8–128 karakter huruf, angka, - _ . :"),
});

const VoidInput = z.object({
  reason: z.string("Alasan pembatalan wajib diisi").trim().min(3, "Alasan pembatalan minimal 3 karakter").max(500),
});

const ListQuery = z
  .object({
    from: localDate.optional(),
    to: localDate.optional(),
    method: z.enum(PAYMENT_METHODS).optional(),
    cashierStaffId: z.uuid().optional(),
    cashAccountId: z.uuid().optional(),
    customerId: z.uuid().optional(),
    subscriptionId: z.uuid().optional(),
    status: z.enum(["valid", "void", "all"]).default("all"),
    /** Cari nomor kuitansi, ID atau nama pelanggan. */
    q: z.string().trim().max(80).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to, { message: "Tanggal awal harus sebelum tanggal akhir", path: ["to"] });

const LookupQuery = z.object({
  q: z.string("Isi kata kunci").trim().min(2, "Minimal 2 karakter").max(80),
});

const RecapQuery = z.object({ date: localDate.optional() });

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/** Error aturan bisnis dari core -> HTTP 400. */
function rule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

/** Rentang waktu [awal from, akhir to) dalam zona Asia/Jakarta. */
function paidAtRange(from: LocalDate | undefined, to: LocalDate | undefined): SQL[] {
  const conds: SQL[] = [];
  if (from) conds.push(gte(payments.paidAt, startOfLocalDay(from, BUSINESS_TIMEZONE)));
  if (to) conds.push(lt(payments.paidAt, startOfLocalDay(addDays(to, 1), BUSINESS_TIMEZONE)));
  return conds;
}

interface CashierSubscription {
  id: string;
  customerId: string;
  status: SubscriptionStatus;
  isFasum: boolean;
  pppoeUsername: string;
  nextDueDate: string | null;
  isolatedSince: string | null;
  createdAt: string;
  package: { id: string; name: string; price: number } | null;
  lastPayment: { id: string; code: string; paidAt: string; amount: number } | null;
}

/** Layanan hidup (belum berhenti) beberapa pelanggan, dengan harga paket & pembayaran terakhir. */
async function cashierSubscriptions(customerIds: string[]) {
  if (!customerIds.length) return new Map<string, ReturnType<typeof decorate>[]>();
  const ids = sql.join(
    customerIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const { rows } = await db.execute<{ sub: CashierSubscription }>(sql`
    select json_build_object(
      'id', s.id, 'customerId', s.customer_id, 'status', s.status, 'isFasum', s.is_fasum,
      'pppoeUsername', s.pppoe_username, 'nextDueDate', s.next_due_date, 'isolatedSince', s.isolated_since,
      'createdAt', s.created_at,
      'package', case when p.id is null then null else json_build_object('id', p.id, 'name', p.name, 'price', p.price) end,
      'lastPayment', (
        select json_build_object('id', x.id, 'code', x.code, 'paidAt', x.paid_at, 'amount', x.amount)
        from payments x where x.subscription_id = s.id and x.voided_at is null
        order by x.created_at desc limit 1)
    ) as sub
    from subscriptions s
    left join packages p on p.id = s.package_id
    where s.customer_id in (${ids}) and s.status <> 'terminated'
    order by s.created_at asc`);
  const today = todayLocal();
  const out = new Map<string, ReturnType<typeof decorate>[]>();
  for (const { sub } of rows) {
    const list = out.get(sub.customerId) ?? [];
    list.push(decorate(sub, today));
    out.set(sub.customerId, list);
  }
  return out;
}

function decorate(sub: CashierSubscription, today: LocalDate) {
  const dueState = subscriptionDueState({ status: sub.status, isFasum: sub.isFasum, nextDueDate: sub.nextDueDate, today });
  const blockedReason = sub.package ? paymentBlockedReason({ status: sub.status, isFasum: sub.isFasum }) : "Paket layanan tidak ditemukan";
  return {
    ...sub,
    dueState,
    daysOverdue: dueState === "overdue" ? daysOverdue(sub.nextDueDate, today) : 0,
    isolated: sub.status === "isolated",
    payable: blockedReason === null,
    blockedReason,
  };
}

/** Kolom pembayaran untuk daftar, detail & kuitansi. */
const paymentColumns = {
  id: payments.id,
  code: payments.code,
  amount: payments.amount,
  normalAmount: payments.normalAmount,
  amountOverrideReason: payments.amountOverrideReason,
  method: payments.method,
  paidAt: payments.paidAt,
  proofDate: payments.proofDate,
  periodStart: payments.periodStart,
  periodEnd: payments.periodEnd,
  periods: payments.periods,
  previousDueDate: payments.previousDueDate,
  restoredFromIsolation: payments.restoredFromIsolation,
  source: payments.source,
  notes: payments.notes,
  voidedAt: payments.voidedAt,
  voidReason: payments.voidReason,
  createdAt: payments.createdAt,
  customerId: payments.customerId,
  customerCode: customers.code,
  customerName: customers.name,
  subscriptionId: payments.subscriptionId,
  pppoeUsername: subscriptions.pppoeUsername,
  packageName: packages.name,
  cashAccountId: payments.cashAccountId,
  cashAccountName: cashAccounts.name,
  cashAccountType: cashAccounts.type,
  cashierStaffId: payments.cashierStaffId,
  cashierName: sql<string | null>`coalesce(${staff.name}, ${payments.cashierLabel})`,
};

function paymentsBaseQuery() {
  return db
    .select(paymentColumns)
    .from(payments)
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .leftJoin(subscriptions, eq(subscriptions.id, payments.subscriptionId))
    .leftJoin(packages, eq(packages.id, subscriptions.packageId))
    .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
    .leftJoin(staff, eq(staff.id, payments.cashierStaffId))
    .$dynamic();
}

/** Detail lengkap satu pembayaran (kuitansi, panel sukses kasir, riwayat). */
async function loadPaymentDetail(id: string) {
  const [row] = await paymentsBaseQuery().where(eq(payments.id, id));
  if (!row) throw new HTTPException(404, { message: "Pembayaran tidak ditemukan" });

  const [[extra], [sub], [latest], [message]] = await Promise.all([
    db
      .select({
        customerPhone: customers.phone,
        customerAddress: customers.address,
        voidedByName: sql<string | null>`(select u.name from "user" u where u.id = ${payments.voidedBy})`,
        cashAccountNumber: cashAccounts.accountNumber,
      })
      .from(payments)
      .innerJoin(customers, eq(customers.id, payments.customerId))
      .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
      .where(eq(payments.id, id)),
    row.subscriptionId
      ? db
          .select({ status: subscriptions.status, nextDueDate: subscriptions.nextDueDate, packageSpeedMbps: packages.speedMbps })
          .from(subscriptions)
          .leftJoin(packages, eq(packages.id, subscriptions.packageId))
          .where(eq(subscriptions.id, row.subscriptionId))
      : [],
    row.subscriptionId
      ? db
          .select({ id: payments.id, code: payments.code })
          .from(payments)
          .where(and(eq(payments.subscriptionId, row.subscriptionId), isNull(payments.voidedAt)))
          .orderBy(desc(payments.createdAt), desc(payments.paidAt))
          .limit(1)
      : [],
    db.select().from(messageOutbox).where(eq(messageOutbox.dedupeKey, `payment:${id}:konfirmasi`)),
  ]);

  const company = await getSettingOrDefault("company", { name: "OMVI NET", phone: "", bankInfo: "", adminWhatsapp: "" });
  const voidBlocked = voidBlockedReason({
    payment: row,
    latest: latest ?? null,
    currentDueDate: sub?.nextDueDate ?? null,
  });
  const msg = message ? toPublicMessage(message) : null;
  return {
    ...row,
    customerPhone: extra?.customerPhone ?? null,
    customerAddress: extra?.customerAddress ?? null,
    cashAccountNumber: extra?.cashAccountNumber ?? null,
    voidedByName: extra?.voidedByName ?? null,
    subscription: sub ? { status: sub.status, nextDueDate: sub.nextDueDate } : null,
    packageSpeedMbps: sub?.packageSpeedMbps ?? null,
    voidBlockedReason: voidBlocked,
    confirmation: msg
      ? { id: msg.id, channel: msg.channel, status: msg.status, holdReason: msg.holdReason, text: msg.body, waMeLink: msg.waMeLink }
      : null,
    company: { name: company.name, phone: company.phone, address: company.address ?? "", logoUrl: await companyLogoUrl() },
  };
}

// ---------------------------------------------------------------------------
// Routes: /api/cashier
// ---------------------------------------------------------------------------

export const cashierRoutes = new Hono<AuthedEnv>()
  /** Cari pelanggan cepat (ID, nama, nomor HP, username PPPoE) + layanan yang bisa dibayar. */
  .get("/lookup", canCashier, v("query", LookupQuery), async (c) => {
    const { q } = c.req.valid("query");
    const like = `%${escapeLikePattern(q)}%`;
    const prefix = `${escapeLikePattern(q)}%`;
    const digits = phoneSearchDigits(q);
    const found = await db
      .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone, address: customers.address })
      .from(customers)
      .where(
        or(
          ilike(customers.code, like),
          ilike(customers.name, like),
          digits ? sql`${customers.phone} like ${`%${digits}%`}` : undefined,
          sql`exists (select 1 from subscriptions x where x.customer_id = ${customers.id} and x.pppoe_username ilike ${like})`,
        ),
      )
      .orderBy(sql`lower(${customers.code}) = lower(${q}) desc`, sql`${customers.code} ilike ${prefix} desc`, asc(customers.name))
      .limit(20);
    const subs = await cashierSubscriptions(found.map((f) => f.id));
    return c.json({ items: found.map((f) => ({ ...f, subscriptions: subs.get(f.id) ?? [] })), today: todayLocal() });
  })

  /** Satu pelanggan (tombol "Bayar" dari profil pelanggan). */
  .get("/customers/:id", canCashier, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const [found] = await db
      .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone, address: customers.address })
      .from(customers)
      .where(eq(customers.id, id));
    if (!found) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });
    const subs = await cashierSubscriptions([id]);
    return c.json({ ...found, subscriptions: subs.get(id) ?? [], today: todayLocal() });
  })

  /** Akun kas aktif untuk pilihan tujuan uang masuk. */
  .get("/cash-accounts", canCashier, async (c) => {
    const rows = await db
      .select({ id: cashAccounts.id, name: cashAccounts.name, type: cashAccounts.type, accountNumber: cashAccounts.accountNumber })
      .from(cashAccounts)
      .where(eq(cashAccounts.active, true))
      .orderBy(asc(cashAccounts.type), asc(cashAccounts.name));
    return c.json(rows);
  });

// ---------------------------------------------------------------------------
// Routes: /api/payments
// ---------------------------------------------------------------------------

export const paymentRoutes = new Hono<AuthedEnv>()
  /** Daftar pembayaran + total sesuai filter. */
  .get("/", canCashier, v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const base: SQL[] = [...paidAtRange(f.from, f.to)];
    if (f.method) base.push(eq(payments.method, f.method));
    if (f.cashierStaffId) base.push(eq(payments.cashierStaffId, f.cashierStaffId));
    if (f.cashAccountId) base.push(eq(payments.cashAccountId, f.cashAccountId));
    if (f.customerId) base.push(eq(payments.customerId, f.customerId));
    if (f.subscriptionId) base.push(eq(payments.subscriptionId, f.subscriptionId));
    if (f.q) {
      const like = `%${escapeLikePattern(f.q)}%`;
      base.push(or(ilike(payments.code, like), ilike(customers.code, like), ilike(customers.name, like))!);
    }
    const statusCond = f.status === "valid" ? isNull(payments.voidedAt) : f.status === "void" ? isNotNull(payments.voidedAt) : undefined;
    const where = and(...base, statusCond);

    const [items, [count], totals, byMethod] = await Promise.all([
      paymentsBaseQuery()
        .where(where)
        .orderBy(desc(payments.paidAt), desc(payments.createdAt))
        .limit(f.pageSize)
        .offset((f.page - 1) * f.pageSize),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(payments)
        .innerJoin(customers, eq(customers.id, payments.customerId))
        .where(where),
      // Total mengabaikan filter status: selalu tampil total sah & total batal
      db
        .select({
          validCount: sql<number>`count(*) filter (where ${payments.voidedAt} is null)::int`,
          validAmount: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.voidedAt} is null), 0)::float8`,
          voidCount: sql<number>`count(*) filter (where ${payments.voidedAt} is not null)::int`,
          voidAmount: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.voidedAt} is not null), 0)::float8`,
        })
        .from(payments)
        .innerJoin(customers, eq(customers.id, payments.customerId))
        .where(and(...base)),
      db
        .select({
          method: payments.method,
          count: sql<number>`count(*)::int`,
          amount: sql<number>`coalesce(sum(${payments.amount}), 0)::float8`,
        })
        .from(payments)
        .innerJoin(customers, eq(customers.id, payments.customerId))
        .where(and(...base, isNull(payments.voidedAt)))
        .groupBy(payments.method)
        .orderBy(payments.method),
    ]);
    return c.json({
      items,
      total: count?.total ?? 0,
      page: f.page,
      pageSize: f.pageSize,
      totals: { ...totals[0]!, byMethod },
    });
  })

  /** Rekap setoran kasir harian: per kasir & metode/akun kas (pembayaran sah), plus yang dibatalkan. */
  .get("/recap", canCashier, v("query", RecapQuery), async (c) => {
    const date = c.req.valid("query").date ?? todayLocal();
    const range = and(...paidAtRange(date, date));
    const [lines, [voided]] = await Promise.all([
      db
        .select({
          cashierStaffId: payments.cashierStaffId,
          cashierName: sql<string>`coalesce(${staff.name}, ${payments.cashierLabel}, 'Tanpa kasir')`,
          method: payments.method,
          cashAccountId: payments.cashAccountId,
          cashAccountName: cashAccounts.name,
          count: sql<number>`count(*)::int`,
          amount: sql<number>`coalesce(sum(${payments.amount}), 0)::float8`,
        })
        .from(payments)
        .leftJoin(staff, eq(staff.id, payments.cashierStaffId))
        .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
        .where(and(range, isNull(payments.voidedAt)))
        .groupBy(payments.cashierStaffId, sql`2`, payments.method, payments.cashAccountId, cashAccounts.name)
        .orderBy(sql`2`, payments.method, cashAccounts.name),
      db
        .select({ count: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${payments.amount}), 0)::float8` })
        .from(payments)
        .where(and(range, isNotNull(payments.voidedAt))),
    ]);

    type Line = (typeof lines)[number];
    const cashiers = new Map<string, { cashierStaffId: string | null; cashierName: string; count: number; amount: number; cashAmount: number; lines: Line[] }>();
    const byMethod = new Map<PaymentMethod, { method: PaymentMethod; count: number; amount: number }>();
    const byAccount = new Map<string, { cashAccountId: string | null; cashAccountName: string | null; count: number; amount: number }>();
    for (const l of lines) {
      const key = l.cashierStaffId ?? `label:${l.cashierName}`;
      const k = cashiers.get(key) ?? { cashierStaffId: l.cashierStaffId, cashierName: l.cashierName, count: 0, amount: 0, cashAmount: 0, lines: [] };
      k.count += l.count;
      k.amount += l.amount;
      if (l.method === "cash") k.cashAmount += l.amount;
      k.lines.push(l);
      cashiers.set(key, k);
      const m = byMethod.get(l.method) ?? { method: l.method, count: 0, amount: 0 };
      m.count += l.count;
      m.amount += l.amount;
      byMethod.set(l.method, m);
      const accKey = l.cashAccountId ?? "-";
      const a = byAccount.get(accKey) ?? { cashAccountId: l.cashAccountId, cashAccountName: l.cashAccountName, count: 0, amount: 0 };
      a.count += l.count;
      a.amount += l.amount;
      byAccount.set(accKey, a);
    }
    const list = [...cashiers.values()];
    return c.json({
      date,
      cashiers: list,
      totals: {
        count: list.reduce((s, k) => s + k.count, 0),
        amount: list.reduce((s, k) => s + k.amount, 0),
        cashAmount: list.reduce((s, k) => s + k.cashAmount, 0),
        byMethod: [...byMethod.values()],
        byAccount: [...byAccount.values()],
      },
      voided: voided ?? { count: 0, amount: 0 },
    });
  })

  /** Pratinjau: periode, nominal, dan jatuh tempo baru (tanpa menyimpan apa pun). */
  .post("/preview", canCashier, v("json", PreviewInput), async (c) => {
    const { subscriptionId, periods } = c.req.valid("json");
    const [row] = await db
      .select({ sub: subscriptions, price: packages.price, packageName: packages.name })
      .from(subscriptions)
      .leftJoin(packages, eq(packages.id, subscriptions.packageId))
      .where(eq(subscriptions.id, subscriptionId));
    if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
    const paymentDate = todayLocal();
    const { cycleDays } = await getSetting("billing");
    const plan = rule(() =>
      planPayment({
        status: row.sub.status,
        isFasum: row.sub.isFasum,
        previousDueDate: row.sub.nextDueDate,
        paymentDate,
        periods,
        unitPrice: row.price ?? 0,
        cycleDays,
      }),
    );
    return c.json({ subscriptionId, packageName: row.packageName, paymentDate, cycleDays, ...plan });
  })

  /** Catat pembayaran (kasir/admin). Wajib header Idempotency-Key. */
  .post("/", canCashier, v("header", IdempotencyHeader), v("json", CreateInput), async (c) => {
    const input = c.req.valid("json");
    const idempotencyKey = c.req.valid("header")["idempotency-key"];
    const user = c.get("user");
    if (input.amount !== null && input.amount !== undefined && !hasRole(user, ["admin"])) {
      throw new HTTPException(403, { message: "Hanya admin yang boleh mengubah nominal pembayaran" });
    }

    const result = await db.transaction((tx) =>
      recordPayment(tx, {
        subscriptionId: input.subscriptionId,
        periods: input.periods,
        method: input.method,
        cashAccountId: input.cashAccountId ?? null,
        source: "cashier",
        amountOverride: input.amount ? { amount: input.amount, reason: input.amountReason ?? "" } : null,
        proofDate: input.method === "transfer" ? (input.proofDate ?? null) : null,
        notes: input.notes ?? null,
        idempotencyKey,
        actor: paymentActor(c),
      }),
    );

    // Setelah commit: buka isolir di jaringan (antrean) & pesan konfirmasi WhatsApp
    await afterPaymentCommitted(result, user.id);
    const whatsapp = input.sendWhatsapp ? await sendPaymentConfirmation(c, result.payment.id) : null;
    const payment = await loadPaymentDetail(result.payment.id);
    return c.json(
      {
        payment,
        replayed: result.replayed,
        wasIsolated: result.wasIsolated,
        networkAction: result.wasIsolated && result.subscription.status === "active" ? ("restore" as const) : null,
        whatsapp,
      },
      result.replayed ? 200 : 201,
    );
  })

  .get("/:id", canCashier, v("param", uuidParam), async (c) => {
    return c.json(await loadPaymentDetail(c.req.valid("param").id));
  })

  /** Buat (ulang) pesan konfirmasi WhatsApp. Idempoten: pesan yang sudah ada dikembalikan. */
  .post("/:id/confirmation", canCashier, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const result = await sendPaymentConfirmation(c, id);
    if (!result.ok) throw new HTTPException(400, { message: result.error });
    return c.json(result);
  })

  /** Batalkan pembayaran (admin): hanya pembayaran terakhir layanan, dengan transaksi kas pembalik. */
  .post("/:id/void", canVoid, v("param", uuidParam), v("json", VoidInput), async (c) => {
    const { id } = c.req.valid("param");
    const { reason } = c.req.valid("json");
    const result = await db.transaction((tx) => voidPayment(tx, { paymentId: id, reason, actor: auditActor(c) }));
    await afterVoidCommitted(result, c.get("user").id);
    return c.json({
      payment: await loadPaymentDetail(id),
      reIsolated: result.reIsolated,
      networkAction: result.reIsolated ? ("isolate" as const) : null,
      reversalTransactionId: result.reversalTransactionId,
    });
  });
