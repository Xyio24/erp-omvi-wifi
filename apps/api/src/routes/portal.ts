/**
 * Portal pelanggan (/api/portal/*): login ID pelanggan + OTP WhatsApp atau tautan sekali pakai dari staf,
 * lalu beranda, riwayat bayar + kuitansi, cara bayar / bayar online, lapor gangguan, ganti WiFi, dan profil.
 *
 * Keamanan (lihat docs/portal-pelanggan.md):
 *  - Sesi pelanggan TERPISAH dari sesi staf (better-auth): cookie sendiri, HttpOnly, SameSite=Lax, Secure di
 *    produksi (awalan __Host-), token acak 256 bit yang hanya disimpan sebagai hash (portal_sessions).
 *  - CSRF: permintaan yang mengubah data wajib JSON dan membawa header Origin yang dikenal (WEB_ORIGIN).
 *  - Setiap query dibatasi ke pelanggan pemilik sesi (customerId dari sesi, bukan dari permintaan).
 *  - Batas laju per IP, per ID pelanggan, dan pasangan; jawaban login seragam (tidak bisa enumerasi akun).
 *  - Portal nonaktif (pengaturan "portal") = semua path di sini menjawab 404.
 */
import {
  PAYMENT_METHOD_LABELS,
  PORTAL_LIMITS,
  PORTAL_LOGIN_ERROR,
  PORTAL_OTP_REQUESTED_MESSAGE,
  PORTAL_TICKET_CATEGORIES,
  PORTAL_TICKET_LIMITS,
  DEFAULT_PAYMENT_INSTRUCTIONS,
  DEFAULT_PORTAL_SETTINGS,
  adminWhatsappLink,
  maskPhone,
  normalizeCustomerCode,
  portalDueText,
  publicBill,
  todayLocal,
} from "@omvi/core";
import { and, desc, eq, isNull, ne } from "@omvi/db";
import { cashAccounts, customers, packages, payments, subscriptions } from "@omvi/db/schema";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env, webOrigins } from "../env";
import { writeAudit } from "../lib/audit";
import { withMinDuration } from "../lib/min-duration";
import { shortHash } from "../lib/portal-crypto";
import { rateLimitStore } from "../lib/rate-limit";
import { clientIp } from "../lib/request-ip";
import { uuidParam, v } from "../lib/validate";
import { wahaConfigured } from "../lib/whatsapp";
import {
  authenticatePortalToken,
  consumeLoginLink,
  portalActor,
  requestOtp,
  revokeAllSessions,
  revokeSession,
  sweepPortal,
  verifyOtp,
  type PortalSessionInfo,
} from "../services/portal-auth";
import { commentFromPortal, getCustomerTicket, listCustomerTickets, reportFromPortal } from "../services/portal-tickets";
import { listWifiRuns, requestWifiChange } from "../services/portal-wifi";
import { createGatewayCheckout, getGatewaySettingsPublic } from "../services/payment-gateway";
import { getSetting, getSettingOrDefault } from "./settings";

interface PortalEnv {
  Variables: { portal: PortalSessionInfo };
}

// ---------------------------------------------------------------------------
// Cookie sesi
// ---------------------------------------------------------------------------

const SECURE = env.NODE_ENV === "production";
/** Awalan __Host- (produksi): cookie hanya untuk host ini, path /, tidak bisa ditimpa subdomain. */
export const PORTAL_COOKIE = SECURE ? "__Host-omvi_portal" : "omvi_portal";

function writeSessionCookie(c: Context, token: string, expiresAt: Date) {
  setCookie(c, PORTAL_COOKIE, token, { httpOnly: true, secure: SECURE, sameSite: "Lax", path: "/", expires: expiresAt });
}
function clearSessionCookie(c: Context) {
  deleteCookie(c, PORTAL_COOKIE, { path: "/", secure: SECURE });
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

/** Batas laju kunci tertentu; melewati batas = 429 dengan Retry-After. `count` memesan satu jatah (hit atomik). */
async function limited(key: string, cfg: { limit: number; windowSec: number }): Promise<{ over: boolean; retryAfter: number }> {
  const { count, ttlSec } = await rateLimitStore().hit(key, cfg.windowSec);
  return { over: count > cfg.limit, retryAfter: ttlSec };
}

function tooMany(c: Context, retryAfter: number) {
  c.header("Retry-After", String(retryAfter));
  return c.json({ error: "Terlalu banyak permintaan. Coba lagi beberapa saat lagi." }, 429);
}

let lastIpWarn = 0;

/**
 * IP klien untuk batas laju. Bila tidak terbaca (konfigurasi proxy salah), permintaan DITOLAK (503) dan
 * kesalahan dicatat, bukan digabung ke satu keranjang bersama yang bisa dihabiskan satu pihak untuk semua pelanggan.
 */
const ip = (c: Context): string => {
  const addr = clientIp(c);
  if (addr) return addr;
  if (Date.now() - lastIpWarn > 60_000) {
    lastIpWarn = Date.now();
    console.error(JSON.stringify({ evt: "portal.ip_tidak_terbaca", hint: "periksa API_TRUSTED_PROXIES dan proxy di depan API", at: new Date().toISOString() }));
  }
  throw new HTTPException(503, { message: "Layanan sedang tidak tersedia. Coba lagi nanti." });
};

/**
 * Waktu respons minimum permintaan OTP, supaya selisih kerja (ID ada + transaksi vs ID tidak ada) tidak
 * bisa dipakai menebak ID pelanggan. Diubah hanya oleh tes (0 di lingkungan test).
 */
export const portalTiming = { otpRequestMinMs: env.NODE_ENV === "test" ? 0 : 600, otpRequestJitterMs: 150 };

/** Portal nonaktif -> 404 seperti path yang tidak ada. Berlaku juga sebelum login. */
const portalEnabled = createMiddleware(async (c, next) => {
  const s = await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS);
  if (!s.enabled) return c.json({ error: "Tidak ditemukan" }, 404);
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
});

/**
 * Perlindungan CSRF untuk metode yang mengubah data: Origin wajib ada dan termasuk WEB_ORIGIN, dan isi
 * harus JSON (form HTML lintas situs tidak bisa mengirim application/json tanpa preflight CORS).
 */
const csrfGuard = createMiddleware(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS") {
    const origin = c.req.header("origin");
    if (!origin || !webOrigins.includes(origin)) throw new HTTPException(403, { message: "Permintaan ditolak" });
    const type = c.req.header("content-type") ?? "";
    // Isi (bila ada) wajib JSON; permintaan tanpa isi tidak membawa Content-Type
    if (type && !type.toLowerCase().startsWith("application/json")) throw new HTTPException(415, { message: "Format permintaan tidak didukung" });
  }
  await next();
});

const apiLimit = createMiddleware(async (c, next) => {
  const r = await limited(`portal:api:${ip(c)}`, PORTAL_LIMITS.api);
  if (r.over) return tooMany(c, r.retryAfter);
  await next();
});

const portalAuth = createMiddleware<PortalEnv>(async (c, next) => {
  const token = getCookie(c, PORTAL_COOKIE);
  const session = token ? await authenticatePortalToken(token) : null;
  if (!session) {
    clearSessionCookie(c);
    return c.json({ error: "Sesi berakhir. Silakan masuk lagi." }, 401);
  }
  c.set("portal", session);
  await next();
  if (session.renewedUntil && token) writeSessionCookie(c, token, session.renewedUntil);
});

/** Pelanggan pemilik sesi; null (sesi dicabut di tengah jalan) dianggap tidak login. */
async function loadCustomer(customerId: string) {
  const [row] = await db
    .select({ id: customers.id, code: customers.code, name: customers.name, phone: customers.phone, address: customers.address })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (!row) throw new HTTPException(401, { message: "Sesi berakhir. Silakan masuk lagi." });
  return row;
}

const STATUS_LABELS: Record<string, string> = {
  pending_install: "Menunggu pemasangan",
  active: "Aktif",
  isolated: "Diisolir (tagihan belum dibayar)",
  suspended: "Ditangguhkan",
  terminated: "Berhenti",
};

const serviceColumns = {
  id: subscriptions.id,
  status: subscriptions.status,
  isFasum: subscriptions.isFasum,
  nextDueDate: subscriptions.nextDueDate,
  packageName: packages.name,
  packagePrice: packages.price,
  speedMbps: packages.speedMbps,
};

/** Layanan milik pelanggan (yang belum berhenti), dengan tagihan. */
async function ownServices(customerId: string) {
  const rows = await db
    .select(serviceColumns)
    .from(subscriptions)
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(and(eq(subscriptions.customerId, customerId), ne(subscriptions.status, "terminated")))
    .orderBy(subscriptions.createdAt);
  const today = todayLocal();
  return rows.map((r) => {
    const bill = publicBill({
      packageName: r.packageName,
      packagePrice: r.packagePrice,
      isFasum: r.isFasum,
      status: r.status,
      nextDueDate: r.nextDueDate,
      today,
    });
    return {
      id: r.id,
      status: r.status,
      statusLabel: STATUS_LABELS[r.status] ?? r.status,
      isFasum: r.isFasum,
      packageName: r.packageName,
      speedMbps: r.speedMbps,
      dueDate: r.nextDueDate,
      dueText: portalDueText(r.nextDueDate, today),
      bill,
    };
  });
}

/** Layanan yang boleh dipilih untuk aksi (tiket, WiFi, bayar): harus milik pelanggan. */
async function requireOwnService(customerId: string, subscriptionId: string) {
  const [s] = await db
    .select({ id: subscriptions.id, status: subscriptions.status, isFasum: subscriptions.isFasum })
    .from(subscriptions)
    .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.customerId, customerId), ne(subscriptions.status, "terminated")));
  if (!s) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  return s;
}

// ---------------------------------------------------------------------------
// Skema
// ---------------------------------------------------------------------------

const customerCodeSchema = z.string().trim().min(1, "ID pelanggan wajib diisi").max(40, "ID pelanggan terlalu panjang");
const OtpRequestBody = z.object({ customerCode: customerCodeSchema });
const OtpVerifyBody = z.object({ customerCode: customerCodeSchema, code: z.string().trim().regex(/^\d{6}$/, "Kode terdiri dari 6 angka") });
const LinkBody = z.object({ token: z.string().trim().min(20).max(100) });
const TicketBody = z.object({
  subscriptionId: z.uuid("Layanan tidak valid"),
  category: z.enum(PORTAL_TICKET_CATEGORIES),
  description: z
    .string()
    .trim()
    .min(PORTAL_TICKET_LIMITS.descriptionMin, `Jelaskan keluhan minimal ${PORTAL_TICKET_LIMITS.descriptionMin} karakter`)
    .max(PORTAL_TICKET_LIMITS.descriptionMax, `Maksimal ${PORTAL_TICKET_LIMITS.descriptionMax} karakter`),
});
const CommentBody = z.object({ body: z.string().trim().min(1, "Isi komentar wajib diisi").max(PORTAL_TICKET_LIMITS.commentMax) });
const WifiBody = z.object({
  subscriptionId: z.uuid("Layanan tidak valid"),
  ssid: z.string().trim().max(32).nullish(),
  password: z.string().max(63).nullish(),
});
const CheckoutBody = z.object({
  subscriptionId: z.uuid("Layanan tidak valid"),
  periods: z.number().int().min(1).max(12).default(1),
  channel: z.enum(["qris", "va"]),
  bankCode: z.string().trim().min(2).max(20).optional(),
});

/** Kunci HMAC/peringkat batas laju untuk ID pelanggan: tidak menyimpan ID mentah di Valkey. */
const idKey = (code: string) => shortHash(normalizeCustomerCode(code));

async function otpAvailable(): Promise<boolean> {
  const portal = await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS);
  if (!portal.otpViaWhatsapp) return false;
  const wa = await getSetting("whatsapp");
  return wa.autoEnabled && wahaConfigured().configured;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const portalRoutes = new Hono<PortalEnv>()
  .use("*", portalEnabled, csrfGuard, apiLimit)

  /** Info halaman masuk (tanpa login): nama perusahaan dan apakah OTP WhatsApp tersedia. */
  .get("/config", async (c) => {
    void sweepPortal().catch(() => undefined);
    const company = await getSettingOrDefault("company", { name: "OMVI NET", bankInfo: "", phone: "", adminWhatsapp: "" });
    return c.json({
      company: { name: company.name },
      otpAvailable: await otpAvailable(),
      whatsappUrl: adminWhatsappLink(company.adminWhatsapp, null, company.name),
    });
  })

  // ----- Login -----
  .post("/otp/request", v("json", OtpRequestBody), async (c) => {
    const { customerCode } = c.req.valid("json");
    const id = idKey(customerCode);
    const addr = ip(c);
    for (const [key, cfg] of [
      [`portal:otpreq:ip:${addr}`, PORTAL_LIMITS.otpRequestPerIp],
      [`portal:otpreq:id:${id}`, PORTAL_LIMITS.otpRequestPerId],
      [`portal:otpreq:idip:${id}:${addr}`, PORTAL_LIMITS.otpRequestPerIdIp],
    ] as const) {
      const r = await limited(key, cfg);
      if (r.over) return tooMany(c, r.retryAfter);
    }
    const meta = { ip: addr, userAgent: c.req.header("user-agent") ?? null };
    await withMinDuration(
      portalTiming.otpRequestMinMs,
      async () => {
        if (await otpAvailable()) await requestOtp(customerCode, meta);
      },
      portalTiming.otpRequestJitterMs,
    );
    // Jawaban sama untuk ID yang ada maupun tidak
    return c.json({ ok: true, message: PORTAL_OTP_REQUESTED_MESSAGE });
  })

  .post("/otp/verify", v("json", OtpVerifyBody), async (c) => {
    const { customerCode, code } = c.req.valid("json");
    const id = idKey(customerCode);
    for (const [key, cfg] of [
      [`portal:otpver:ip:${ip(c)}`, PORTAL_LIMITS.otpVerifyPerIp],
      [`portal:otpver:id:${id}`, PORTAL_LIMITS.otpVerifyPerId],
    ] as const) {
      const r = await limited(key, cfg);
      if (r.over) return tooMany(c, r.retryAfter);
    }
    const result = await verifyOtp(customerCode, code, { ip: clientIp(c), userAgent: c.req.header("user-agent") ?? null });
    if (!result.ok) return c.json({ error: PORTAL_LOGIN_ERROR }, 401);
    writeSessionCookie(c, result.token, result.expiresAt);
    return c.json({ ok: true, customer: { code: result.customer.code } });
  })

  .post("/link/consume", v("json", LinkBody), async (c) => {
    const r = await limited(`portal:link:ip:${ip(c)}`, PORTAL_LIMITS.linkPerIp);
    if (r.over) return tooMany(c, r.retryAfter);
    const { token } = c.req.valid("json");
    const result = await consumeLoginLink(token, { ip: clientIp(c), userAgent: c.req.header("user-agent") ?? null });
    if (!result.ok) return c.json({ error: "Tautan tidak berlaku (sudah dipakai atau kedaluwarsa). Minta tautan baru kepada admin." }, 401);
    writeSessionCookie(c, result.token, result.expiresAt);
    return c.json({ ok: true, customer: { code: result.customer.code } });
  })

  // ----- Semua di bawah ini butuh sesi pelanggan -----
  .use("*", portalAuth)

  .post("/logout", async (c) => {
    const s = c.get("portal");
    await revokeSession(s, portalActor({ code: s.customerCode }, { ip: clientIp(c) }));
    clearSessionCookie(c);
    return c.json({ ok: true });
  })

  .post("/logout-all", async (c) => {
    const s = c.get("portal");
    const revoked = await db.transaction((tx) => revokeAllSessions(tx, s.customerId, portalActor({ code: s.customerCode }, { ip: clientIp(c) })));
    clearSessionCookie(c);
    return c.json({ ok: true, revoked });
  })

  /** Beranda: layanan (status, paket, jatuh tempo, tagihan), cara bayar, dan fitur yang diaktifkan. */
  .get("/home", async (c) => {
    const s = c.get("portal");
    const [customer, services, portal, company, instructions, gateway] = await Promise.all([
      loadCustomer(s.customerId),
      ownServices(s.customerId),
      getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS),
      getSettingOrDefault("company", { name: "OMVI NET", bankInfo: "", phone: "", adminWhatsapp: "" }),
      getSettingOrDefault("payment_instructions", { ...DEFAULT_PAYMENT_INSTRUCTIONS }),
      getGatewaySettingsPublic(),
    ]);
    return c.json({
      customer: { code: customer.code, name: customer.name },
      company: { name: company.name, phone: company.phone || null },
      services,
      payment: instructions,
      gateway,
      features: { ticket: portal.allowTicket, wifi: portal.allowWifiChange },
      whatsappUrl: adminWhatsappLink(company.adminWhatsapp, customer.code, company.name),
      today: todayLocal(),
    });
  })

  /** Profil: data disamarkan; perubahan nomor/nama/alamat hanya lewat admin. */
  .get("/profile", async (c) => {
    const s = c.get("portal");
    const customer = await loadCustomer(s.customerId);
    const company = await getSettingOrDefault("company", { name: "OMVI NET", bankInfo: "", phone: "", adminWhatsapp: "" });
    return c.json({
      code: customer.code,
      name: customer.name,
      address: customer.address,
      phoneMasked: maskPhone(customer.phone),
      services: (await ownServices(s.customerId)).map((x) => ({ id: x.id, packageName: x.packageName, speedMbps: x.speedMbps, statusLabel: x.statusLabel })),
      whatsappUrl: adminWhatsappLink(company.adminWhatsapp, customer.code, company.name),
    });
  })

  // ----- Pembayaran & kuitansi -----
  .get("/payments", async (c) => {
    const s = c.get("portal");
    const rows = await db
      .select({
        id: payments.id,
        code: payments.code,
        amount: payments.amount,
        method: payments.method,
        paidAt: payments.paidAt,
        periods: payments.periods,
        periodStart: payments.periodStart,
        periodEnd: payments.periodEnd,
        packageName: packages.name,
      })
      .from(payments)
      .leftJoin(subscriptions, eq(subscriptions.id, payments.subscriptionId))
      .leftJoin(packages, eq(packages.id, subscriptions.packageId))
      .where(and(eq(payments.customerId, s.customerId), isNull(payments.voidedAt)))
      .orderBy(desc(payments.paidAt))
      .limit(60);
    return c.json({ items: rows.map((r) => ({ ...r, methodLabel: PAYMENT_METHOD_LABELS[r.method] })) });
  })

  /** Kuitansi milik sendiri (tanpa nama kasir/rekening internal). Pembayaran orang lain = 404. */
  .get("/payments/:id/receipt", v("param", uuidParam), async (c) => {
    const s = c.get("portal");
    const { id } = c.req.valid("param");
    const [row] = await db
      .select({
        code: payments.code,
        amount: payments.amount,
        method: payments.method,
        paidAt: payments.paidAt,
        periods: payments.periods,
        periodStart: payments.periodStart,
        periodEnd: payments.periodEnd,
        proofDate: payments.proofDate,
        customerCode: customers.code,
        customerName: customers.name,
        packageName: packages.name,
        speedMbps: packages.speedMbps,
        cashAccountName: cashAccounts.name,
      })
      .from(payments)
      .innerJoin(customers, eq(customers.id, payments.customerId))
      .leftJoin(subscriptions, eq(subscriptions.id, payments.subscriptionId))
      .leftJoin(packages, eq(packages.id, subscriptions.packageId))
      .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
      .where(and(eq(payments.id, id), eq(payments.customerId, s.customerId), isNull(payments.voidedAt)));
    if (!row) throw new HTTPException(404, { message: "Kuitansi tidak ditemukan" });
    const company = await getSettingOrDefault("company", { name: "OMVI NET", bankInfo: "", phone: "", adminWhatsapp: "" });
    const { cashAccountName, ...rest } = row;
    return c.json({
      ...rest,
      methodLabel: row.method === "transfer" && cashAccountName ? `Transfer ${cashAccountName}` : PAYMENT_METHOD_LABELS[row.method],
      company: { name: company.name, phone: company.phone || null },
    });
  })

  /** Bayar online (QRIS / virtual account) lewat payment gateway; hanya bila gateway aktif. */
  .post("/checkout", v("json", CheckoutBody), async (c) => {
    const s = c.get("portal");
    const body = c.req.valid("json");
    const r = await limited(`portal:checkout:${s.customerId}`, PORTAL_LIMITS.checkoutPerCustomer);
    if (r.over) return tooMany(c, r.retryAfter);
    // Layanan milik sendiri lebih dulu: layanan orang lain selalu 404, apa pun status gateway
    const sub = await requireOwnService(s.customerId, body.subscriptionId);
    const gateway = await getGatewaySettingsPublic();
    if (!gateway.enabled) throw new HTTPException(409, { message: "Pembayaran online belum aktif. Gunakan cara bayar yang tersedia." });
    if (!gateway.channels.includes(body.channel)) throw new HTTPException(409, { message: "Metode pembayaran ini belum tersedia" });
    if (body.channel === "va" && (!body.bankCode || !gateway.banks.some((b) => b.code === body.bankCode))) throw new HTTPException(400, { message: "Pilih bank untuk virtual account" });
    if (sub.isFasum) throw new HTTPException(409, { message: "Layanan ini tidak ditagih" });
    const actor = portalActor({ code: s.customerCode }, { ip: clientIp(c), userAgent: c.req.header("user-agent") });
    const checkout = await createGatewayCheckout({
      subscriptionId: sub.id,
      periods: body.periods,
      channel: body.channel,
      bankCode: body.channel === "va" ? body.bankCode : undefined,
      actor: { ...actor, requestSource: "portal" },
    });
    await writeAudit(db, actor, {
      action: "portal.checkout",
      entityType: "subscription",
      entityId: sub.id,
      after: { checkoutId: checkout.checkoutId, channel: checkout.channel, amount: checkout.amount, periods: body.periods },
    });
    return c.json(checkout, 201);
  })

  // ----- Lapor gangguan -----
  .get("/tickets", async (c) => c.json({ items: await listCustomerTickets(c.get("portal").customerId) }))

  .get("/tickets/:id", v("param", uuidParam), async (c) => c.json(await getCustomerTicket(c.get("portal").customerId, c.req.valid("param").id)))

  .post("/tickets", v("json", TicketBody), async (c) => {
    const s = c.get("portal");
    if (!(await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS)).allowTicket) throw new HTTPException(403, { message: "Lapor gangguan lewat portal sedang dimatikan. Hubungi admin." });
    const r = await limited(`portal:ticket:${s.customerId}`, PORTAL_LIMITS.ticketCreatePerCustomer);
    if (r.over) return tooMany(c, r.retryAfter);
    const body = c.req.valid("json");
    const result = await reportFromPortal(s.customerId, portalActor({ code: s.customerCode }, { ip: clientIp(c), userAgent: c.req.header("user-agent") }), body);
    return c.json(result, result.deduped ? 200 : 201);
  })

  .post("/tickets/:id/comments", v("param", uuidParam), v("json", CommentBody), async (c) => {
    const s = c.get("portal");
    if (!(await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS)).allowTicket) throw new HTTPException(403, { message: "Lapor gangguan lewat portal sedang dimatikan. Hubungi admin." });
    const r = await limited(`portal:comment:${s.customerId}`, PORTAL_LIMITS.commentPerCustomer);
    if (r.over) return tooMany(c, r.retryAfter);
    await commentFromPortal(s.customerId, portalActor({ code: s.customerCode }, { ip: clientIp(c), userAgent: c.req.header("user-agent") }), c.req.valid("param").id, c.req.valid("json").body);
    return c.json({ ok: true }, 201);
  })

  // ----- WiFi -----
  .get("/wifi", async (c) => {
    const s = c.get("portal");
    const services = await db.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.customerId, s.customerId), ne(subscriptions.status, "terminated")));
    return c.json({ items: await listWifiRuns(services.map((x) => x.id)) });
  })

  .post("/wifi", v("json", WifiBody), async (c) => {
    const s = c.get("portal");
    if (!(await getSettingOrDefault("portal", DEFAULT_PORTAL_SETTINGS)).allowWifiChange) throw new HTTPException(403, { message: "Ganti WiFi lewat portal sedang dimatikan. Hubungi admin." });
    const r = await limited(`portal:wifi:${s.customerId}`, PORTAL_LIMITS.wifiPerCustomer);
    if (r.over) return tooMany(c, r.retryAfter);
    const body = c.req.valid("json");
    const run = await requestWifiChange(s.customerId, portalActor({ code: s.customerCode }, { ip: clientIp(c), userAgent: c.req.header("user-agent") }), body);
    return c.json(run, 202);
  });
