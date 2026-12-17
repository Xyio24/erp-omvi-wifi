/**
 * Uji portal pelanggan (/api/portal/*): alur OTP, tautan login sekali pakai dari staf, sesi + IDOR, tiket
 * (buat, dedupe, visibilitas), ganti WiFi (dry-run OLT), kuitansi milik sendiri, dan portal nonaktif -> 404.
 * Data fiktif (Pelanggan Contoh, 0812-0000-xxxx, 62812000xxxx, SN ZTEG0000xxxx). WAHA dan OLT TIDAK dihubungi:
 * pesan hanya masuk antrean (tidak ada worker), run OLT hanya baris + job di transport memori.
 */
import { and, desc, eq, inArray } from "@omvi/db";
import {
  auditLogs,
  customers,
  messageOutbox,
  oltActionRuns,
  olts,
  packages,
  payments,
  ponPorts,
  portalLoginLinks,
  portalOtps,
  portalSessions,
  settings,
  subscriptions,
  ticketEvents,
  tickets,
} from "@omvi/db/schema";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const gw = vi.hoisted(() => ({ enabled: false, calls: [] as unknown[] }));
vi.mock("../src/services/payment-gateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/payment-gateway")>()),
  getGatewaySettingsPublic: async () => ({ enabled: gw.enabled, channels: gw.enabled ? ["qris", "va"] : [], banks: gw.enabled ? [{ code: "BCA", name: "BCA" }] : [] }),
  createGatewayCheckout: async (input: unknown) => {
    gw.calls.push(input);
    return { checkoutId: "chk-uji-1", provider: "uji", channel: "qris", amount: 150_000, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), qrString: "00020101UJI" };
  },
}));

import { PORTAL_LIMITS, PORTAL_LOGIN_ERROR, PORTAL_OTP_MAX_ATTEMPTS, PORTAL_OTP_REQUESTED_MESSAGE } from "@omvi/core";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { setRateLimitStore, MemoryRateLimitStore } from "../src/lib/rate-limit";
import { createSecretBox } from "../src/lib/secrets";
import { memoryOltTransport, type MemoryOltTransport } from "../src/services/olt-actions";
import { portalTiming } from "../src/routes/portal";
import { sweepPortal } from "../src/services/portal-auth";
import { loginAs, ORIGIN, peer, type Client } from "./auth-helpers";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const COOKIE = "omvi_portal";

let owner: Client, admin: Client, kasir: Client, teknisi: Client, sales: Client;
let oltQueue: MemoryOltTransport;
let seq = 0;
let ipSeq = 10;
let originalSettings: Record<string, unknown> = {};
const originalEnv = { url: process.env.WAHA_URL, key: process.env.WAHA_API_KEY };
const responses: string[] = [];

const created = { customers: [] as string[], subs: [] as string[], packages: [] as string[], olts: [] as string[], pons: [] as string[] };

/** IP unik per pemanggilan supaya batas laju per IP tidak saling mengganggu antar tes. */
const nextIp = () => `203.0.113.${(ipSeq = (ipSeq % 240) + 1)}`;

interface PInit {
  method?: string;
  body?: unknown;
  cookie?: string | null;
  ip?: string;
  origin?: string | null;
  contentType?: string;
}

async function portal(path: string, init: PInit = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  const origin = init.origin === undefined ? ORIGIN : init.origin;
  if (origin) headers.origin = origin;
  if (init.cookie) headers.cookie = `${COOKIE}=${init.cookie}`;
  const hasBody = init.body !== undefined;
  if (hasBody) headers["content-type"] = init.contentType ?? "application/json";
  const res = await app.request(
    `/api/portal${path}`,
    { method: init.method ?? "GET", headers, body: hasBody ? (typeof init.body === "string" ? init.body : JSON.stringify(init.body)) : undefined },
    peer(init.ip ?? nextIp()),
  );
  responses.push(`${init.method ?? "GET"} ${path} ${res.status} ${await res.clone().text()}`);
  return res;
}

const sessionCookie = (res: Response): string | null => {
  const c = res.headers.getSetCookie().find((x) => x.startsWith(`${COOKIE}=`));
  return c ? decodeURIComponent(c.split(";")[0]!.slice(COOKIE.length + 1)) : null;
};

async function setSetting(key: string, value: unknown) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
const setPortal = (over: Record<string, unknown> = {}) => setSetting("portal", { enabled: true, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true, ...over });
const setWhatsapp = (autoEnabled: boolean) => setSetting("whatsapp", { autoEnabled, minDelaySec: 5, maxDelaySec: 20, dailyLimit: 200 });

interface Fixture {
  customerId: string;
  code: string;
  subId: string;
  phone: string | null;
}

async function makeCustomer(over: { phone?: string | null; status?: "active" | "isolated"; onu?: boolean; name?: string } = {}): Promise<Fixture> {
  const tag = `${Date.now() % 1_000_000}${++seq}`;
  const [pkg] = await db.insert(packages).values({ name: `Paket Portal ${tag}`, speedMbps: 20, price: 150_000, mikrotikProfile: "PAKET-20M" }).returning();
  created.packages.push(pkg!.id);
  const phone = over.phone === undefined ? `62812000${String(seq).padStart(4, "0")}` : over.phone;
  const [c] = await db.insert(customers).values({ code: `PRT${tag}`, name: over.name ?? "Pelanggan Contoh", phone, address: "Jl. Contoh No. 1, Jakarta", nik: "3171000000000001" }).returning();
  created.customers.push(c!.id);
  let ponPortId: string | null = null;
  if (over.onu) {
    const [olt] = await db
      .insert(olts)
      .values({ name: `OLT-PRT-${tag}`, mgmtHost: "192.0.2.10", cliProtocol: "telnet", cliUsername: "noc-uji", cliPasswordEnc: box.encrypt("sandi-olt-uji-77") })
      .returning();
    created.olts.push(olt!.id);
    const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
    created.pons.push(pon!.id);
    ponPortId = pon!.id;
  }
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: c!.id,
      packageId: pkg!.id,
      status: over.status ?? "active",
      nextDueDate: "2099-01-01",
      pppoeUsername: `prt${tag}`,
      ponPortId,
      onuIndex: over.onu ? 1 : null,
    })
    .returning();
  created.subs.push(sub!.id);
  return { customerId: c!.id, code: c!.code, subId: sub!.id, phone };
}

/** Kode OTP terakhir pelanggan, dibaca dari pesan antrean (tidak ada WhatsApp sungguhan). */
async function latestOtpCode(customerId: string): Promise<string> {
  const [otp] = await db.select().from(portalOtps).where(eq(portalOtps.customerId, customerId)).orderBy(desc(portalOtps.createdAt)).limit(1);
  const [msg] = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "portal_otp"), eq(messageOutbox.refId, otp!.id)));
  const m = /\*(\d{6})\*/.exec(msg!.body);
  expect(m, msg?.body).not.toBeNull();
  return m![1]!;
}

async function requestOtp(code: string, ip = nextIp()) {
  return portal("/otp/request", { method: "POST", body: { customerCode: code }, ip });
}

async function loginWithOtp(f: Fixture): Promise<string> {
  const ip = nextIp();
  expect((await requestOtp(f.code, ip)).status).toBe(200);
  const res = await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code: await latestOtpCode(f.customerId) }, ip });
  expect(res.status).toBe(200);
  return sessionCookie(res)!;
}

async function loginWithLink(f: Fixture, staff: Client = admin): Promise<{ cookie: string; url: string }> {
  const res = await staff(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" });
  expect(res.status).toBe(201);
  const body = await j(res);
  const token = /#t=([A-Za-z0-9_-]+)$/.exec(body.url)![1]!;
  const consumed = await portal("/link/consume", { method: "POST", body: { token } });
  expect(consumed.status).toBe(200);
  return { cookie: sessionCookie(consumed)!, url: body.url };
}

beforeAll(async () => {
  [owner, admin, kasir, teknisi, sales] = await Promise.all([
    loginAs("portal-owner@test.local", ["owner"]),
    loginAs("portal-admin@test.local", ["admin"]),
    loginAs("portal-kasir@test.local", ["kasir"]),
    loginAs("portal-teknisi@test.local", ["teknisi"]),
    loginAs("portal-sales@test.local", ["sales"]),
  ]);
  const rows = await db.select().from(settings).where(inArray(settings.key, ["portal", "whatsapp", "zte", "provisioning"]));
  originalSettings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  oltQueue = memoryOltTransport();
  setRateLimitStore(new MemoryRateLimitStore());
  // WAHA "terkonfigurasi" (alamat loopback buntu): pesan hanya masuk antrean, tidak ada yang mengirim
  process.env.WAHA_URL = "http://127.0.0.1:9";
  process.env.WAHA_API_KEY = "kunci-uji-portal";
});

beforeEach(async () => {
  oltQueue.jobs.length = 0;
  oltQueue.failWith = null;
  gw.enabled = false;
  gw.calls.length = 0;
  await setPortal();
  await setWhatsapp(true);
  await setSetting("zte", { dryRun: true });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(originalSettings)) await setSetting(key, value);
  if (!originalSettings.portal) await db.delete(settings).where(eq(settings.key, "portal"));
  process.env.WAHA_URL = originalEnv.url ?? "";
  process.env.WAHA_API_KEY = originalEnv.key ?? "";
  setRateLimitStore(undefined);
  const ids = created.customers;
  if (ids.length) {
    await db.delete(messageOutbox).where(inArray(messageOutbox.refType, ["portal_otp", "portal_link"]));
    const tk = await db.select({ id: tickets.id }).from(tickets).where(inArray(tickets.customerId, ids));
    if (tk.length) await db.delete(tickets).where(inArray(tickets.id, tk.map((t) => t.id)));
    await db.delete(payments).where(inArray(payments.customerId, ids));
    await db.delete(oltActionRuns).where(inArray(oltActionRuns.subscriptionId, created.subs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
    await db.delete(customers).where(inArray(customers.id, ids));
    if (created.pons.length) await db.delete(ponPorts).where(inArray(ponPorts.id, created.pons));
    if (created.olts.length) await db.delete(olts).where(inArray(olts.id, created.olts));
    await db.delete(packages).where(inArray(packages.id, created.packages));
  }
  // Rahasia tidak boleh bocor di respons mana pun: token sesi hanya di cookie, kode OTP tidak pernah di respons
  for (const r of responses) {
    expect(r).not.toMatch(/Enc"|secretPayload|tokenHash|codeHash|nik|3171000000000001/);
  }
  await pool.end();
});

// ---------------------------------------------------------------------------
describe("portal nonaktif", () => {
  it("semua path /api/portal menjawab 404, juga dengan sesi yang sah", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithOtp(f);
    expect((await portal("/home", { cookie })).status).toBe(200);

    await setPortal({ enabled: false });
    for (const [method, path, body] of [
      ["GET", "/config", undefined],
      ["POST", "/otp/request", { customerCode: f.code }],
      ["POST", "/otp/verify", { customerCode: f.code, code: "123456" }],
      ["POST", "/link/consume", { token: "a".repeat(43) }],
      ["GET", "/home", undefined],
      ["GET", "/tickets", undefined],
      ["POST", "/wifi", { subscriptionId: f.subId, ssid: "UjiWifi" }],
    ] as const) {
      const res = await portal(path, { method, body, cookie });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await j(res)).toEqual({ error: "Tidak ditemukan" });
    }
    await setPortal({ enabled: true });
    expect((await portal("/home", { cookie })).status).toBe(200);
  });

  it("bawaan seed: nonaktif", async () => {
    await db.delete(settings).where(eq(settings.key, "portal"));
    expect((await portal("/config")).status).toBe(404);
    await setPortal();
  });

  it("pembuatan link oleh staf ditolak (409) saat portal nonaktif", async () => {
    const f = await makeCustomer();
    await setPortal({ enabled: false });
    expect((await admin(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" })).status).toBe(409);
  });
});

// ---------------------------------------------------------------------------
describe("config & header", () => {
  it("config: nama perusahaan + OTP tersedia hanya bila kirim otomatis & WAHA siap; header tanpa cache", async () => {
    const res = await portal("/config");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    const body = await j(res);
    expect(body.otpAvailable).toBe(true);
    expect(Object.keys(body).sort()).toEqual(["company", "otpAvailable", "whatsappUrl"]);

    await setWhatsapp(false);
    expect((await j(portal("/config"))).otpAvailable).toBe(false);
    await setWhatsapp(true);
    await setPortal({ otpViaWhatsapp: false });
    expect((await j(portal("/config"))).otpAvailable).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("login OTP", () => {
  it("OTP dikirim sebagai pesan PORTAL_OTP; disimpan hanya sebagai hash; berhasil -> sesi (cookie HttpOnly, hash di DB)", async () => {
    const f = await makeCustomer();
    const res = await requestOtp(f.code);
    expect(res.status).toBe(200);
    expect(await j(res)).toEqual({ ok: true, message: PORTAL_OTP_REQUESTED_MESSAGE });

    const [otp] = await db.select().from(portalOtps).where(eq(portalOtps.customerId, f.customerId));
    const [msg] = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "portal_otp"), eq(messageOutbox.refId, otp!.id)));
    expect(msg).toMatchObject({ templateKey: "PORTAL_OTP", channel: "waha", status: "queued", toChatId: `${f.phone}@c.us` });
    const code = await latestOtpCode(f.customerId);
    expect(otp!.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(otp!.codeHash).not.toContain(code);
    expect(otp!.expiresAt.getTime() - Date.now()).toBeGreaterThan(4 * 60_000);
    expect(otp!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000);

    const ok = await portal("/otp/verify", { method: "POST", body: { customerCode: f.code.toLowerCase(), code } });
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`))!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//);
    const token = sessionCookie(ok)!;
    expect(token.length).toBeGreaterThanOrEqual(40);
    const sessions = await db.select().from(portalSessions).where(eq(portalSessions.customerId, f.customerId));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sessions[0]!.tokenHash).not.toContain(token);
    expect(sessions[0]!.method).toBe("otp");
    // Masa berlaku sesi 30 hari
    expect(sessions[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);

    // OTP sekali pakai; kode dihapus dari teks pesan di log
    expect((await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code } })).status).toBe(401);
    const [after] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, msg!.id));
    expect(after!.body).not.toContain(code);

    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.customerId), eq(auditLogs.action, "portal.login")));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorLabel).toBe(`Pelanggan ${f.code} (portal)`);
  });

  it("tidak bisa enumerasi akun: jawaban sama untuk ID ada, tidak ada, tanpa nomor, dan tanpa layanan", async () => {
    const withPhone = await makeCustomer();
    const noPhone = await makeCustomer({ phone: null });
    const noService = await makeCustomer();
    await db.update(subscriptions).set({ status: "terminated" }).where(eq(subscriptions.id, noService.subId));

    const answers = [];
    for (const code of [withPhone.code, "TIDAKADA999", noPhone.code, noService.code]) {
      const res = await requestOtp(code);
      answers.push([res.status, await j(res)]);
    }
    for (const a of answers) expect(a).toEqual(answers[0]);
    // Hanya yang sah yang menghasilkan OTP
    expect(await db.select().from(portalOtps).where(eq(portalOtps.customerId, noPhone.customerId))).toHaveLength(0);
    expect(await db.select().from(portalOtps).where(eq(portalOtps.customerId, noService.customerId))).toHaveLength(0);
    expect(await db.select().from(portalOtps).where(eq(portalOtps.customerId, withPhone.customerId))).toHaveLength(1);

    // Verifikasi: ID tidak ada, tidak punya OTP, dan kode salah memberi jawaban yang persis sama
    const verifyAnswers = [];
    for (const [code, otp] of [["TIDAKADA999", "123456"], [noPhone.code, "123456"], [withPhone.code, "000000"]] as const) {
      const res = await portal("/otp/verify", { method: "POST", body: { customerCode: code, code: otp } });
      verifyAnswers.push([res.status, await j(res)]);
    }
    for (const a of verifyAnswers) expect(a).toEqual([401, { error: PORTAL_LOGIN_ERROR }]);
  });

  it("OTP tidak dibuat bila kirim otomatis WhatsApp mati atau OTP dimatikan (kode tidak menumpuk di log pesan)", async () => {
    const f = await makeCustomer();
    await setWhatsapp(false);
    expect((await requestOtp(f.code)).status).toBe(200);
    await setWhatsapp(true);
    await setPortal({ otpViaWhatsapp: false });
    expect((await requestOtp(f.code)).status).toBe(200);
    expect(await db.select().from(portalOtps).where(eq(portalOtps.customerId, f.customerId))).toHaveLength(0);
  });

  it("maksimal 5 percobaan: setelah itu kode yang benar pun ditolak", async () => {
    const f = await makeCustomer();
    await requestOtp(f.code);
    const good = await latestOtpCode(f.customerId);
    const wrong = good === "000000" ? "111111" : "000000";
    for (let i = 0; i < PORTAL_OTP_MAX_ATTEMPTS; i++) {
      expect((await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code: wrong }, ip: nextIp() })).status).toBe(401);
    }
    const [otp] = await db.select().from(portalOtps).where(eq(portalOtps.customerId, f.customerId));
    expect(otp!.attempts).toBe(PORTAL_OTP_MAX_ATTEMPTS);
    const res = await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code: good }, ip: nextIp() });
    expect(res.status).toBe(401);
    expect(await j(res)).toEqual({ error: PORTAL_LOGIN_ERROR });
    expect(sessionCookie(res)).toBeNull();
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.customerId), eq(auditLogs.action, "portal.otp_locked")))).length).toBe(1);
  });

  it("OTP kedaluwarsa ditolak; OTP baru membatalkan yang lama", async () => {
    const f = await makeCustomer();
    await requestOtp(f.code);
    const first = await latestOtpCode(f.customerId);
    await db.update(portalOtps).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(portalOtps.customerId, f.customerId));
    expect((await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code: first } })).status).toBe(401);

    await requestOtp(f.code);
    const second = await latestOtpCode(f.customerId);
    await requestOtp(f.code);
    const third = await latestOtpCode(f.customerId);
    // Pesan kode lama yang belum terkirim dibatalkan
    const otps = await db.select().from(portalOtps).where(eq(portalOtps.customerId, f.customerId));
    const msgs = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "portal_otp"), inArray(messageOutbox.refId, otps.map((o) => o.id))));
    expect(msgs.filter((m) => m.status === "queued")).toHaveLength(1);
    if (second !== third) expect((await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code: second } })).status).toBe(401);
    expect((await portal("/otp/verify", { method: "POST", body: { customerCode: f.code, code: third } })).status).toBe(200);
  });

  it("sapuan berkala membersihkan pesan OTP basi dan baris lama", async () => {
    const f = await makeCustomer();
    await requestOtp(f.code);
    await db.update(portalOtps).set({ createdAt: new Date(Date.now() - 10 * 60_000), expiresAt: new Date(Date.now() - 5 * 60_000) }).where(eq(portalOtps.customerId, f.customerId));
    await db.update(messageOutbox).set({ createdAt: new Date(Date.now() - 10 * 60_000) }).where(eq(messageOutbox.refType, "portal_otp"));
    await sweepPortal(new Date(), true);
    const msgs = await db.select().from(messageOutbox).where(eq(messageOutbox.refType, "portal_otp"));
    expect(msgs.every((m) => m.status === "cancelled" && !/\d{6}/.test(m.body))).toBe(true);
  });

  it("validasi masukan: ID kosong / kode bukan 6 angka -> 400", async () => {
    expect((await portal("/otp/request", { method: "POST", body: { customerCode: "" } })).status).toBe(400);
    expect((await portal("/otp/request", { method: "POST", body: {} })).status).toBe(400);
    expect((await portal("/otp/verify", { method: "POST", body: { customerCode: "X1", code: "12ab56" } })).status).toBe(400);
    expect((await portal("/otp/verify", { method: "POST", body: { customerCode: "X1", code: "12345" } })).status).toBe(400);
  });

  it("permintaan OTP selalu selambat waktu minimum: ID ada dan tidak ada tidak dibedakan lewat waktu respons", async () => {
    const f = await makeCustomer();
    const saved = { ...portalTiming };
    portalTiming.otpRequestMinMs = 250;
    portalTiming.otpRequestJitterMs = 0;
    try {
      for (const code of [f.code, "TIDAKADA-WAKTU"]) {
        const t0 = Date.now();
        expect((await requestOtp(code)).status).toBe(200);
        expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
      }
    } finally {
      Object.assign(portalTiming, saved);
    }
  });

  it("IP klien tidak terbaca: ditolak 503 (tidak ada keranjang batas laju bersama)", async () => {
    const res = await app.request(
      "/api/portal/otp/request",
      { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ customerCode: "ABC123" }) },
    );
    expect(res.status).toBe(503);
  });

  it("batas laju: per ID, per IP, dan verifikasi per IP -> 429 + Retry-After", async () => {
    const f = await makeCustomer();
    // Per ID pelanggan (dari IP berbeda-beda)
    for (let i = 0; i < PORTAL_LIMITS.otpRequestPerId.limit; i++) expect((await requestOtp(f.code, nextIp())).status).toBe(200);
    const blocked = await requestOtp(f.code, nextIp());
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

    // Per IP (ID berbeda-beda, ID yang tidak ada ikut dihitung)
    const ip = "198.51.100.77";
    for (let i = 0; i < PORTAL_LIMITS.otpRequestPerIp.limit; i++) expect((await requestOtp(`TIDAKADA${i}`, ip)).status).toBe(200);
    expect((await requestOtp("TIDAKADA-LAGI", ip)).status).toBe(429);

    // Verifikasi per IP
    const vip = "198.51.100.78";
    for (let i = 0; i < PORTAL_LIMITS.otpVerifyPerIp.limit; i++) expect((await portal("/otp/verify", { method: "POST", body: { customerCode: `V${i}`, code: "123456" }, ip: vip })).status).toBe(401);
    expect((await portal("/otp/verify", { method: "POST", body: { customerCode: "V-LAGI", code: "123456" }, ip: vip })).status).toBe(429);
  });
});

// ---------------------------------------------------------------------------
describe("tautan login dari staf", () => {
  it("RBAC: admin, kasir, owner boleh; teknisi, sales, tanpa login ditolak; validasi & 404", async () => {
    const f = await makeCustomer();
    const url = `/api/customers/${f.customerId}/portal/login-link`;
    for (const c of [admin, kasir, owner]) expect((await c(url, { method: "POST" })).status).toBe(201);
    for (const c of [teknisi, sales]) expect((await c(url, { method: "POST" })).status).toBe(403);
    expect((await app.request(url, { method: "POST" })).status).toBe(401);
    expect((await admin("/api/customers/bukan-uuid/portal/login-link", { method: "POST" })).status).toBe(400);
    expect((await admin("/api/customers/00000000-0000-4000-8000-000000000000/portal/login-link", { method: "POST" })).status).toBe(404);
    expect((await teknisi(`/api/customers/${f.customerId}/portal`)).status).toBe(403);
    expect((await sales(`/api/customers/${f.customerId}/portal/sessions`, { method: "DELETE" })).status).toBe(403);
  });

  it("tautan sekali pakai: hash di DB, teks WhatsApp manual (wa.me), audit tanpa token, tautan lama dicabut", async () => {
    const f = await makeCustomer();
    const res = await admin(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" });
    expect(res.status).toBe(201);
    const body = await j(res);
    expect(body.url).toMatch(new RegExp(`^${ORIGIN.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/portal/masuk#t=[A-Za-z0-9_-]{40,}$`));
    const token = /#t=(.+)$/.exec(body.url)![1]!;
    const ttl = new Date(body.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(23 * 3_600_000);
    expect(ttl).toBeLessThanOrEqual(24 * 3_600_000);
    expect(body.message.text).toContain(body.url);
    expect(body.message.waMeLink).toContain("wa.me/");

    const [link] = await db.select().from(portalLoginLinks).where(eq(portalLoginLinks.customerId, f.customerId));
    expect(link!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(link!.tokenHash).not.toContain(token);
    const [msg] = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "portal_link"), eq(messageOutbox.refId, link!.id)));
    expect(msg).toMatchObject({ templateKey: "PORTAL_LINK", channel: "manual", status: "manual_pending" });

    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.customerId), eq(auditLogs.action, "portal.link_create")));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain(token);

    // Tautan baru mencabut yang lama
    const second = await j(admin(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" }));
    const oldToken = token;
    expect((await portal("/link/consume", { method: "POST", body: { token: oldToken } })).status).toBe(401);
    const newToken = /#t=(.+)$/.exec(second.url)![1]!;
    const ok = await portal("/link/consume", { method: "POST", body: { token: newToken } });
    expect(ok.status).toBe(200);
    expect((await db.select().from(portalSessions).where(eq(portalSessions.customerId, f.customerId)))[0]!.method).toBe("link");
    // Sekali pakai; token dihapus dari teks pesan
    expect((await portal("/link/consume", { method: "POST", body: { token: newToken } })).status).toBe(401);
    const msgs = await db.select().from(messageOutbox).where(eq(messageOutbox.refType, "portal_link"));
    expect(msgs.some((m) => m.body.includes(newToken))).toBe(false);
  });

  it("tautan kedaluwarsa / tidak dikenal / berbentuk salah ditolak dengan pesan sama", async () => {
    const f = await makeCustomer();
    const body = await j(admin(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" }));
    const token = /#t=(.+)$/.exec(body.url)![1]!;
    await db.update(portalLoginLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(portalLoginLinks.customerId, f.customerId));
    const answers = [];
    for (const t of [token, "x".repeat(43), "pendek-sekali-12345678"]) {
      const res = await portal("/link/consume", { method: "POST", body: { token: t } });
      answers.push([res.status, await j(res)]);
    }
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(answers[0]![0]).toBe(401);
    expect((await portal("/link/consume", { method: "POST", body: { token: "pendek" } })).status).toBe(400);
  });

  it("pelanggan tanpa nomor WhatsApp: tautan tetap dibuat, pesan tidak", async () => {
    const f = await makeCustomer({ phone: null });
    const res = await admin(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" });
    expect(res.status).toBe(201);
    const body = await j(res);
    expect(body.message).toBeNull();
    expect(body.messageError).toContain("nomor WhatsApp");
    expect(body.url).toContain("/portal/masuk#t=");
  });

  it("status portal pelanggan & cabut semua sesi", async () => {
    const f = await makeCustomer();
    const { cookie } = await loginWithLink(f);
    await loginWithOtp(f);
    await admin(`/api/customers/${f.customerId}/portal/login-link`, { method: "POST" });
    const status = await j(admin(`/api/customers/${f.customerId}/portal`));
    expect(status).toMatchObject({ enabled: true, activeSessions: 2 });
    expect(status.activeLink).not.toBeNull();
    expect(status.lastLoginAt).not.toBeNull();

    const res = await admin(`/api/customers/${f.customerId}/portal/sessions`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect((await j(res)).revoked).toBe(2);
    expect((await portal("/home", { cookie })).status).toBe(401);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.customerId), eq(auditLogs.action, "portal.logout_all")))).toHaveLength(1);
    expect((await j(admin(`/api/customers/${f.customerId}/portal`))).activeLink).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("sesi", () => {
  it("tanpa cookie / cookie palsu -> 401; cookie sesi staf tidak berlaku di portal", async () => {
    expect((await portal("/home")).status).toBe(401);
    expect((await portal("/home", { cookie: "a".repeat(43) })).status).toBe(401);
    expect((await portal("/home", { cookie: "bukan token!" })).status).toBe(401);
    const res = await portal("/home", { cookie: "a".repeat(43) });
    expect(res.headers.get("set-cookie") ?? "").toMatch(/omvi_portal=;|Max-Age=0|Expires=/i);
    // Sesi staf (better-auth) tidak dapat dipakai sebagai sesi pelanggan
    const staffRes = await app.request("/api/portal/home", { headers: { origin: ORIGIN } }, peer(nextIp()));
    expect(staffRes.status).toBe(401);
  });

  it("beranda: layanan sendiri dengan status, paket, jatuh tempo, tagihan; tanpa data internal", async () => {
    const f = await makeCustomer({ name: "Pelanggan Contoh" });
    await db.update(subscriptions).set({ nextDueDate: "2000-01-01", status: "isolated" }).where(eq(subscriptions.id, f.subId));
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const home = await j(portal("/home", { cookie }));
    expect(home.customer).toEqual({ code: f.code, name: "Pelanggan Contoh" });
    expect(home.services).toHaveLength(1);
    expect(home.services[0]).toMatchObject({ id: f.subId, status: "isolated", packageName: expect.stringContaining("Paket Portal"), bill: { amountDue: 150_000, isolated: true, state: "overdue" } });
    expect(home.features).toEqual({ ticket: true, wifi: true });
    expect(home.gateway).toEqual({ enabled: false, channels: [], banks: [] });
    const json = JSON.stringify(home);
    expect(json).not.toMatch(/pppoe|nik|odpPort|ponPort|onuIndex/i);
    expect(json).not.toContain("3171000000000001");
  });

  it("profil: nomor HP disamarkan, NIK tidak tampil", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const profile = await j(portal("/profile", { cookie }));
    expect(profile.phoneMasked).toMatch(/^6281\*+\d{4}$/);
    expect(profile.phoneMasked).not.toBe(f.phone);
    expect(JSON.stringify(profile)).not.toContain(f.phone!);
    // Yang dilarang: kunci "nik" dan nilai NIK utuh. Awalan "3171" sendiri bukan rahasia dan bisa muncul kebetulan di
    // kode pelanggan (angka dari jam), id acak (UUID heksadesimal) atau stempel waktu, jadi tidak dipakai sebagai pola.
    expect(Object.keys(profile).some((k) => /nik|ktp/i.test(k))).toBe(false);
    expect(JSON.stringify(profile)).not.toContain("3171000000000001");
  });

  it("keluar mencabut sesi; keluar dari semua perangkat mencabut sesi lain", async () => {
    const f = await makeCustomer();
    const a = await loginWithLink(f).then((x) => x.cookie);
    const b = await loginWithOtp(f);
    expect((await portal("/logout", { method: "POST", cookie: a })).status).toBe(200);
    expect((await portal("/home", { cookie: a })).status).toBe(401);
    expect((await portal("/home", { cookie: b })).status).toBe(200);
    const c = await loginWithLink(f).then((x) => x.cookie);
    const all = await portal("/logout-all", { method: "POST", cookie: c });
    expect(all.status).toBe(200);
    expect((await j(all)).revoked).toBe(2);
    expect((await portal("/home", { cookie: b })).status).toBe(401);
    expect((await portal("/home", { cookie: c })).status).toBe(401);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.customerId), eq(auditLogs.action, "portal.logout")))).length).toBe(1);
  });

  it("sesi kedaluwarsa ditolak; sesi bergulir (sliding) diperpanjang dan cookie ditulis ulang", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithOtp(f);
    const [s] = await db.select().from(portalSessions).where(eq(portalSessions.customerId, f.customerId));
    // Sentuh terakhir 2 jam lalu, sisa 5 hari -> diperpanjang ke ~30 hari
    await db.update(portalSessions).set({ lastSeenAt: new Date(Date.now() - 2 * 3_600_000), expiresAt: new Date(Date.now() + 5 * 86_400_000) }).where(eq(portalSessions.id, s!.id));
    const res = await portal("/home", { cookie });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBe(cookie);
    const [after] = await db.select().from(portalSessions).where(eq(portalSessions.id, s!.id));
    expect(after!.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
    // Dipakai lagi segera: tidak menulis ulang
    expect(sessionCookie(await portal("/home", { cookie }))).toBeNull();
    // Kedaluwarsa
    await db.update(portalSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(portalSessions.id, s!.id));
    expect((await portal("/home", { cookie })).status).toBe(401);
  });

  it("maksimal 10 sesi aktif per pelanggan: yang paling lama dicabut", async () => {
    const f = await makeCustomer();
    const first = (await loginWithLink(f)).cookie;
    for (let i = 0; i < 10; i++) await loginWithLink(f);
    expect((await portal("/home", { cookie: first })).status).toBe(401);
    const alive = await db.select().from(portalSessions).where(and(eq(portalSessions.customerId, f.customerId)));
    expect(alive.filter((s) => !s.revokedAt)).toHaveLength(10);
  });

  it("CSRF: metode yang mengubah data wajib Origin yang dikenal dan isi JSON", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    expect((await portal("/logout", { method: "POST", cookie, origin: null })).status).toBe(403);
    expect((await portal("/logout", { method: "POST", cookie, origin: "https://jahat.example" })).status).toBe(403);
    expect((await portal("/tickets", { method: "POST", cookie, origin: "https://jahat.example", body: { subscriptionId: f.subId, category: "lainnya", description: "keluhan uji portal" } })).status).toBe(403);
    expect((await portal("/tickets", { method: "POST", cookie, body: "subscriptionId=x", contentType: "application/x-www-form-urlencoded" })).status).toBe(415);
    // Sesi masih utuh setelah percobaan ditolak
    expect((await portal("/home", { cookie })).status).toBe(200);
    expect((await portal("/home", { cookie, origin: "https://jahat.example" })).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
describe("lapor gangguan (tiket)", () => {
  it("membuat tiket saluran portal; laporan kedua untuk layanan sama menjadi komentar (tidak ada tiket ganda)", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const body = { subscriptionId: f.subId, category: "internet_mati", description: "Internet mati sejak pagi, lampu LOS merah" };
    const res = await portal("/tickets", { method: "POST", cookie, body });
    expect(res.status).toBe(201);
    const first = await j(res);
    expect(first.deduped).toBe(false);

    const [t] = await db.select().from(tickets).where(eq(tickets.customerId, f.customerId));
    expect(t).toMatchObject({ channel: "portal", category: "internet_mati", status: "open", subscriptionId: f.subId, priority: "normal" });
    expect(t!.id).toBe(first.ticketId);

    const again = await portal("/tickets", { method: "POST", cookie, body: { ...body, category: "lambat", description: "Masih mati, tolong dicek segera" } });
    expect(again.status).toBe(200);
    expect(await j(again)).toEqual({ deduped: true, ticketId: first.ticketId });
    expect(await db.select().from(tickets).where(eq(tickets.customerId, f.customerId))).toHaveLength(1);
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t!.id));
    expect(events.filter((e) => e.kind === "comment" && e.visibility === "customer")).toHaveLength(1);

    // Audit portal
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, t!.id), eq(auditLogs.actorLabel, `Pelanggan ${f.code} (portal)`)));
    expect(audit.map((a) => a.action).sort()).toEqual(["portal.ticket_comment", "ticket.create"]);

    // Setelah tiket selesai, laporan baru = tiket baru
    await db.update(tickets).set({ status: "resolved", resolvedAt: new Date() }).where(eq(tickets.id, t!.id));
    const fresh = await portal("/tickets", { method: "POST", cookie, body });
    expect(fresh.status).toBe(201);
    expect(await db.select().from(tickets).where(eq(tickets.customerId, f.customerId))).toHaveLength(2);

    // Staf melihat saluran "portal"
    const staffView = await j(owner(`/api/tickets/${t!.id}`));
    expect(JSON.stringify(staffView)).toContain("portal");
  });

  it("balasan pelanggan pada tiket 'menunggu pelanggan' mengembalikannya ke 'diproses'", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const { ticketId } = await j(portal("/tickets", { method: "POST", cookie, body: { subscriptionId: f.subId, category: "lambat", description: "Internet terasa lambat sore hari" } }));
    expect((await admin(`/api/tickets/${ticketId}/status`, { method: "POST", body: { status: "waiting_customer", note: "tanya jam kejadian" } })).status).toBeLessThan(300);

    // Komentar langsung
    expect((await portal(`/tickets/${ticketId}/comments`, { method: "POST", cookie, body: { body: "Biasanya jam 7 malam" } })).status).toBeLessThan(300);
    let [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    expect(t!.status).toBe("in_progress");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId));
    expect(events.some((e) => e.kind === "status" && e.fromStatus === "waiting_customer" && e.toStatus === "in_progress")).toBe(true);

    // Laporan baru yang digabung ke tiket yang sama (dedupe) juga membalas
    expect((await admin(`/api/tickets/${ticketId}/status`, { method: "POST", body: { status: "waiting_customer", note: "tunggu info" } })).status).toBeLessThan(300);
    const again = await portal("/tickets", { method: "POST", cookie, body: { subscriptionId: f.subId, category: "lambat", description: "Masih lambat tiap malam" } });
    expect((await j(again)).deduped).toBe(true);
    [t] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    expect(t!.status).toBe("in_progress");
  });

  it("pelanggan hanya melihat status & komentar berlabel pelanggan; catatan internal tidak pernah keluar", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const { ticketId } = await j(portal("/tickets", { method: "POST", cookie, body: { subscriptionId: f.subId, category: "putus_putus", description: "Koneksi putus-putus setiap malam" } }));

    expect((await admin(`/api/tickets/${ticketId}/comments`, { method: "POST", body: { body: "RAHASIA-INTERNAL cek tiang depan rumah", visibility: "internal" } })).status).toBeLessThan(300);
    expect((await admin(`/api/tickets/${ticketId}/comments`, { method: "POST", body: { body: "Kami jadwalkan teknisi besok pagi", visibility: "customer" } })).status).toBeLessThan(300);
    expect((await admin(`/api/tickets/${ticketId}/status`, { method: "POST", body: { status: "in_progress", note: "RAHASIA-INTERNAL catatan status" } })).status).toBeLessThan(300);

    const detail = await j(portal(`/tickets/${ticketId}`, { cookie }));
    const text = JSON.stringify(detail);
    expect(text).not.toContain("RAHASIA-INTERNAL");
    expect(text).toContain("Kami jadwalkan teknisi besok pagi");
    expect(detail.statusLabel).toBeTruthy();
    expect(detail.timeline.some((e: any) => e.by === "staff" && e.text.includes("jadwalkan"))).toBe(true);
    expect(detail.timeline.some((e: any) => e.kind === "status" && e.text === "Tiket sedang diproses tim kami")).toBe(true);
    // Tidak ada penanggung jawab, prioritas, SLA, atau work order
    expect(text).not.toMatch(/"(assigneeStaffId|priority|slaDueAt|slaStartedAt|workOrderId|createdBy|actorUserId|firstResponseAt)"/);
    const list = await j(portal("/tickets", { cookie }));
    expect(list.items).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/"(assigneeStaffId|priority|slaDueAt|workOrderId|description)"/);
  });

  it("uraian tiket buatan staf (bukan dari portal) tidak ditampilkan; komentar pelanggan di tiket berjalan", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const [t] = await db
      .insert(tickets)
      .values({ code: `TK-PRT-${Date.now() % 1_000_000}${++seq}`, customerId: f.customerId, subscriptionId: f.subId, channel: "telepon", category: "lainnya", priority: "high", subject: "Telepon masuk", description: "CATATAN-STAF pelanggan rewel", slaStartedAt: new Date(), slaDueAt: new Date() })
      .returning();
    const detail = await j(portal(`/tickets/${t!.id}`, { cookie }));
    expect(detail.description).toBeNull();
    expect(JSON.stringify(detail)).not.toContain("CATATAN-STAF");

    const res = await portal(`/tickets/${t!.id}/comments`, { method: "POST", cookie, body: { body: "Sudah saya restart ONT, tetap mati" } });
    expect(res.status).toBe(201);
    const after = await j(portal(`/tickets/${t!.id}`, { cookie }));
    expect(after.timeline.at(-1)).toMatchObject({ kind: "comment", by: "customer", text: "Sudah saya restart ONT, tetap mati" });

    await db.update(tickets).set({ status: "closed" }).where(eq(tickets.id, t!.id));
    expect((await portal(`/tickets/${t!.id}/comments`, { method: "POST", cookie, body: { body: "Masih mati" } })).status).toBe(409);
  });

  it("validasi & pengaturan: uraian pendek, kategori tak dikenal, layanan bukan UUID -> 400; allowTicket mati -> 403", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const ok = { subscriptionId: f.subId, category: "lainnya", description: "keluhan uji portal" };
    expect((await portal("/tickets", { method: "POST", cookie, body: { ...ok, description: "pendek" } })).status).toBe(400);
    expect((await portal("/tickets", { method: "POST", cookie, body: { ...ok, category: "bebas" } })).status).toBe(400);
    expect((await portal("/tickets", { method: "POST", cookie, body: { ...ok, subscriptionId: "bukan-uuid" } })).status).toBe(400);
    expect((await portal("/tickets", { method: "POST", cookie, body: { ...ok, description: "x".repeat(1001) } })).status).toBe(400);
    expect((await portal("/tickets/bukan-uuid", { cookie })).status).toBe(400);
    expect(await db.select().from(tickets).where(eq(tickets.customerId, f.customerId))).toHaveLength(0);

    await setPortal({ allowTicket: false });
    expect((await portal("/tickets", { method: "POST", cookie, body: ok })).status).toBe(403);
    expect((await j(portal("/home", { cookie }))).features.ticket).toBe(false);
  });

  it("batas laju pembuatan tiket per pelanggan -> 429", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    for (let i = 0; i < PORTAL_LIMITS.ticketCreatePerCustomer.limit; i++) {
      const r = await portal("/tickets", { method: "POST", cookie, body: { subscriptionId: f.subId, category: "lainnya", description: `keluhan uji portal ke ${i}` } });
      expect(r.status).toBeLessThan(300);
    }
    expect((await portal("/tickets", { method: "POST", cookie, body: { subscriptionId: f.subId, category: "lainnya", description: "keluhan uji portal lagi" } })).status).toBe(429);
  });
});

// ---------------------------------------------------------------------------
describe("ganti WiFi", () => {
  it("membuat run OLT onu_wifi dry-run (antrean), tanpa password di baris/respons; hasil dilaporkan dengan bahasa pelanggan", async () => {
    const f = await makeCustomer({ onu: true });
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const pw = "SandiWifiUji-2026";
    const res = await portal("/wifi", { method: "POST", cookie, body: { subscriptionId: f.subId, ssid: "OMVI-Uji01", password: pw } });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run).toMatchObject({ subscriptionId: f.subId, ssid: "OMVI-Uji01", passwordChanged: true, state: "pending" });
    expect(JSON.stringify(run)).not.toContain(pw);

    const rows = await db.select().from(oltActionRuns).where(eq(oltActionRuns.subscriptionId, f.subId));
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({ action: "onu_wifi", status: "queued", actorLabel: expect.stringContaining("Pelanggan") });
    expect(row.params).toMatchObject({ source: "portal", ssid: "OMVI-Uji01", passwordChanged: true, onuIndex: 1 });
    expect(JSON.stringify(row.params)).not.toContain(pw);
    expect(JSON.stringify(row.commands)).not.toContain(pw);
    expect(row.commands.length).toBeGreaterThan(0);
    expect(row.secretPayloadEnc).toBeTruthy();
    expect(row.secretPayloadEnc).not.toContain(pw);
    expect(box.decrypt(row.secretPayloadEnc!)).toContain(pw);
    // Masuk antrean OLT (worker yang mengeksekusi; dry-run bawaan karena zte.dryRun & OLT belum live)
    expect(oltQueue.jobs).toHaveLength(1);
    expect(oltQueue.jobs[0]!.data).toEqual({ runId: row.id });

    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.subId), eq(auditLogs.action, "portal.wifi_request")));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain(pw);

    // Selagi masih diproses, permintaan berikutnya ditolak
    const busy = await portal("/wifi", { method: "POST", cookie, body: { subscriptionId: f.subId, ssid: "OMVI-Uji02" } });
    expect(busy.status).toBe(409);
    expect(await db.select().from(oltActionRuns).where(eq(oltActionRuns.subscriptionId, f.subId))).toHaveLength(1);

    // Status: menunggu -> (worker menulis dry_run) -> diterima menunggu diterapkan admin
    let list = await j(portal("/wifi", { cookie }));
    expect(list.items[0]).toMatchObject({ state: "pending" });
    await db.update(oltActionRuns).set({ status: "dry_run", error: "detail teknis OLT rahasia", output: "output OLT", finishedAt: new Date() }).where(eq(oltActionRuns.id, row.id));
    list = await j(portal("/wifi", { cookie }));
    expect(list.items[0]).toMatchObject({ state: "recorded", ssid: "OMVI-Uji01", passwordChanged: true });
    expect(list.items[0].label).toContain("menunggu diterapkan");
    expect(JSON.stringify(list)).not.toMatch(/rahasia|output OLT|commands|secret/i);
    await db.update(oltActionRuns).set({ status: "failed" }).where(eq(oltActionRuns.id, row.id));
    expect((await j(portal("/wifi", { cookie }))).items[0].state).toBe("failed");
    await db.update(oltActionRuns).set({ status: "ok" }).where(eq(oltActionRuns.id, row.id));
    expect((await j(portal("/wifi", { cookie }))).items[0].state).toBe("applied");
  });

  it("validasi: tanpa isian, SSID bersepasi, password pendek / berspasi -> 400 dan tidak ada run", async () => {
    const f = await makeCustomer({ onu: true });
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    for (const body of [
      { subscriptionId: f.subId },
      { subscriptionId: f.subId, ssid: "nama wifi" },
      { subscriptionId: f.subId, ssid: "a".repeat(33) },
      { subscriptionId: f.subId, password: "pendek" },
      { subscriptionId: f.subId, password: "ada spasi di sini" },
      { subscriptionId: f.subId, password: 'ada"kutip-ganda' },
      { subscriptionId: "bukan-uuid", ssid: "OMVI-Uji" },
    ]) {
      expect((await portal("/wifi", { method: "POST", cookie, body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(await db.select().from(oltActionRuns).where(eq(oltActionRuns.subscriptionId, f.subId))).toHaveLength(0);
    expect(oltQueue.jobs).toHaveLength(0);
  });

  it("layanan tanpa ONU terdaftar / diisolir ditolak dengan pesan ramah (tanpa detail teknis); allowWifiChange mati -> 403", async () => {
    const noOnu = await makeCustomer({ onu: false });
    const isolated = await makeCustomer({ onu: true, status: "isolated" });
    const c1 = await loginWithLink(noOnu).then((x) => x.cookie);
    const c2 = await loginWithLink(isolated).then((x) => x.cookie);
    const r1 = await portal("/wifi", { method: "POST", cookie: c1, body: { subscriptionId: noOnu.subId, ssid: "OMVI-Uji" } });
    expect(r1.status).toBe(409);
    expect((await j(r1)).error).toBe("Perangkat Anda belum bisa diatur dari portal. Hubungi admin.");
    expect((await portal("/wifi", { method: "POST", cookie: c2, body: { subscriptionId: isolated.subId, ssid: "OMVI-Uji" } })).status).toBe(409);

    const f = await makeCustomer({ onu: true });
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    await setPortal({ allowWifiChange: false });
    expect((await portal("/wifi", { method: "POST", cookie, body: { subscriptionId: f.subId, ssid: "OMVI-Uji" } })).status).toBe(403);
    expect((await j(portal("/home", { cookie }))).features.wifi).toBe(false);
  });

  it("batas laju permintaan WiFi per pelanggan -> 429", async () => {
    const f = await makeCustomer({ onu: true });
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    for (let i = 0; i < PORTAL_LIMITS.wifiPerCustomer.limit; i++) {
      await db.update(oltActionRuns).set({ status: "ok" }).where(eq(oltActionRuns.subscriptionId, f.subId));
      expect((await portal("/wifi", { method: "POST", cookie, body: { subscriptionId: f.subId, ssid: `OMVI-Uji${i}` } })).status).toBe(202);
    }
    await db.update(oltActionRuns).set({ status: "ok" }).where(eq(oltActionRuns.subscriptionId, f.subId));
    expect((await portal("/wifi", { method: "POST", cookie, body: { subscriptionId: f.subId, ssid: "OMVI-Lagi" } })).status).toBe(429);
  });
});

// ---------------------------------------------------------------------------
describe("pembayaran & kuitansi", () => {
  async function addPayment(f: Fixture, over: Partial<typeof payments.$inferInsert> = {}) {
    const [p] = await db
      .insert(payments)
      .values({
        code: `KW-PRT-${Date.now() % 1_000_000}${++seq}`,
        customerId: f.customerId,
        subscriptionId: f.subId,
        amount: 150_000,
        method: "cash",
        source: "cashier",
        periods: 1,
        periodStart: "2026-11-01",
        periodEnd: "2026-12-01",
        cashierLabel: "Kasir Rahasia",
        notes: "CATATAN-KASIR",
        ...over,
      })
      .returning();
    return p!;
  }

  it("riwayat dan kuitansi hanya milik sendiri; pembayaran dibatalkan tidak tampil; tanpa data internal", async () => {
    const a = await makeCustomer();
    const b = await makeCustomer();
    const pa = await addPayment(a);
    const pa2 = await addPayment(a, { amount: 300_000, periods: 2 });
    const voided = await addPayment(a, { voidedAt: new Date(), voidReason: "salah input" });
    const pb = await addPayment(b);
    const cookieA = await loginWithLink(a).then((x) => x.cookie);

    const list = await j(portal("/payments", { cookie: cookieA }));
    const ids = list.items.map((p: any) => p.id);
    expect(ids).toEqual(expect.arrayContaining([pa.id, pa2.id]));
    expect(ids).not.toContain(voided.id);
    expect(ids).not.toContain(pb.id);
    expect(list.items[0].methodLabel).toBe("Tunai");

    const receipt = await j(portal(`/payments/${pa.id}/receipt`, { cookie: cookieA }));
    expect(receipt).toMatchObject({ code: pa.code, amount: 150_000, customerCode: a.code, methodLabel: "Tunai", periods: 1, periodEnd: "2026-12-01" });
    expect(receipt.company.name).toBeTruthy();
    expect(JSON.stringify(receipt)).not.toMatch(/Kasir Rahasia|CATATAN-KASIR|cashAccount|"nik"|3171000000000001/i);

    // IDOR: kuitansi orang lain & pembayaran dibatalkan = 404 yang sama dengan id yang tidak ada
    const other = await portal(`/payments/${pb.id}/receipt`, { cookie: cookieA });
    const none = await portal("/payments/00000000-0000-4000-8000-000000000000/receipt", { cookie: cookieA });
    expect(other.status).toBe(404);
    expect(await j(other)).toEqual(await j(none));
    expect((await portal(`/payments/${voided.id}/receipt`, { cookie: cookieA })).status).toBe(404);
    expect((await portal("/payments/bukan-uuid/receipt", { cookie: cookieA })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
describe("bayar online (kontrak gateway)", () => {
  it("gateway mati -> 409; aktif -> checkout dipanggil dengan layanan milik sendiri dan masuk audit", async () => {
    const f = await makeCustomer();
    const cookie = await loginWithLink(f).then((x) => x.cookie);
    const body = { subscriptionId: f.subId, periods: 2, channel: "qris" };
    const off = await portal("/checkout", { method: "POST", cookie, body });
    expect(off.status).toBe(409);
    expect((await j(off)).error).toContain("belum aktif");
    expect(gw.calls).toHaveLength(0);

    gw.enabled = true;
    expect((await j(portal("/home", { cookie }))).gateway).toEqual({ enabled: true, channels: ["qris", "va"], banks: [{ code: "BCA", name: "BCA" }] });
    const res = await portal("/checkout", { method: "POST", cookie, body });
    expect(res.status).toBe(201);
    expect(await j(res)).toMatchObject({ checkoutId: "chk-uji-1", channel: "qris", amount: 150_000, qrString: "00020101UJI" });
    expect(gw.calls).toHaveLength(1);
    expect(gw.calls[0]).toMatchObject({ subscriptionId: f.subId, periods: 2, channel: "qris", actor: { userId: null, label: `Pelanggan ${f.code} (portal)` } });
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.subId), eq(auditLogs.action, "portal.checkout")))).toHaveLength(1);

    // VA wajib bank yang dikenal; validasi periode & saluran
    expect((await portal("/checkout", { method: "POST", cookie, body: { subscriptionId: f.subId, periods: 1, channel: "va" } })).status).toBe(400);
    expect((await portal("/checkout", { method: "POST", cookie, body: { subscriptionId: f.subId, periods: 1, channel: "va", bankCode: "XYZ" } })).status).toBe(400);
    expect((await portal("/checkout", { method: "POST", cookie, body: { subscriptionId: f.subId, periods: 99, channel: "qris" } })).status).toBe(400);
    expect((await portal("/checkout", { method: "POST", cookie, body: { subscriptionId: f.subId, periods: 1, channel: "kartu" } })).status).toBe(400);
    expect(gw.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
describe("IDOR: semua data dibatasi ke pelanggan pemilik sesi", () => {
  it("layanan, tiket, WiFi, dan checkout milik pelanggan lain dijawab 404 (sama dengan tidak ada)", async () => {
    const a = await makeCustomer({ onu: true });
    const b = await makeCustomer({ onu: true });
    gw.enabled = true;
    const cookieA = await loginWithLink(a).then((x) => x.cookie);
    const cookieB = await loginWithLink(b).then((x) => x.cookie);
    const { ticketId: ticketB } = await j(portal("/tickets", { method: "POST", cookie: cookieB, body: { subscriptionId: b.subId, category: "internet_mati", description: "Internet B mati total sejak tadi" } }));

    // Tiket B
    const t1 = await portal(`/tickets/${ticketB}`, { cookie: cookieA });
    const t2 = await portal("/tickets/00000000-0000-4000-8000-000000000000", { cookie: cookieA });
    expect(t1.status).toBe(404);
    expect(await j(t1)).toEqual(await j(t2));
    expect((await portal(`/tickets/${ticketB}/comments`, { method: "POST", cookie: cookieA, body: { body: "komentar nyasar" } })).status).toBe(404);
    expect((await j(portal("/tickets", { cookie: cookieA }))).items).toEqual([]);
    expect(await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, ticketB), eq(ticketEvents.body, "komentar nyasar")))).toHaveLength(0);

    // Membuat tiket / mengubah WiFi / bayar atas layanan B dari sesi A
    const ticketBody = { subscriptionId: b.subId, category: "internet_mati", description: "Menyerang layanan orang lain" };
    expect((await portal("/tickets", { method: "POST", cookie: cookieA, body: ticketBody })).status).toBe(404);
    expect((await portal("/wifi", { method: "POST", cookie: cookieA, body: { subscriptionId: b.subId, ssid: "Dibajak" } })).status).toBe(404);
    expect((await portal("/checkout", { method: "POST", cookie: cookieA, body: { subscriptionId: b.subId, periods: 1, channel: "qris" } })).status).toBe(404);
    expect(gw.calls).toHaveLength(0);
    expect(await db.select().from(oltActionRuns).where(eq(oltActionRuns.subscriptionId, b.subId))).toHaveLength(0);
    expect(await db.select().from(tickets).where(eq(tickets.customerId, a.customerId))).toHaveLength(0);
    // Riwayat WiFi hanya milik sendiri
    await portal("/wifi", { method: "POST", cookie: cookieB, body: { subscriptionId: b.subId, ssid: "OMVI-Milik-B" } });
    expect((await j(portal("/wifi", { cookie: cookieA }))).items).toEqual([]);
    expect((await j(portal("/wifi", { cookie: cookieB }))).items).toHaveLength(1);
    // Beranda hanya memuat layanan sendiri
    const home = await j(portal("/home", { cookie: cookieA }));
    expect(home.services.map((s: any) => s.id)).toEqual([a.subId]);
    expect(JSON.stringify(home)).not.toContain(b.code);
    expect(UUID_RE.test(JSON.stringify(home.customer))).toBe(false);
  });
});

describe("daftar route terbuka", () => {
  it("hanya config, OTP, dan tautan login yang terbuka tanpa sesi; selainnya 401", async () => {
    const OPEN = ["GET /api/portal/config", "POST /api/portal/otp/request", "POST /api/portal/otp/verify", "POST /api/portal/link/consume"];
    const routes = [...new Set(app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/api/portal")).map((r) => `${r.method} ${r.path}`))];
    expect(routes.length).toBeGreaterThan(12);
    for (const key of OPEN) expect(routes).toContain(key);
    for (const key of routes.filter((r) => !OPEN.includes(r))) {
      const [method, rawPath] = key.split(" ") as [string, string];
      const path = rawPath.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "00000000-0000-4000-8000-000000000000");
      const res = await portal(path.slice("/api/portal".length), { method, body: method === "GET" || method === "DELETE" ? undefined : {} });
      expect(res.status, key).toBe(401);
    }
  });
});
