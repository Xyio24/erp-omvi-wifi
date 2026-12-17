/**
 * Halaman publik tanpa login (/api/public/*): isolir (dikenali dari IP) dan cek tagihan.
 * Data fiktif; sampel traffic dimasukkan langsung ke tabel (poller tidak dijalankan).
 * Peer soket dipalsukan lewat bindings Node (helper `peer`); rentang pelanggan uji = 198.51.100.0/24.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "@omvi/db";
import { auditLogs, customers, packages, settings, subscriptions, trafficSamples } from "@omvi/db/schema";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { normalizeIp } from "../src/lib/client-ip";
import { parseIsolirNets, resolveIsolirCaller } from "../src/lib/isolir-peer";
import { MemoryRateLimitStore, setRateLimitStore, ValkeyRateLimitStore } from "../src/lib/rate-limit";
import { CEK_TAGIHAN_ERROR, PUBLIC_LIMITS } from "../src/routes/public";
import { loginAs, peer, type Client } from "./auth-helpers";

// Gateway pembayaran palsu: aktif/tidak diatur per tes (tanpa menyentuh provider)
const gw = vi.hoisted(() => ({ enabled: false }));
vi.mock("../src/services/payment-gateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/payment-gateway")>()),
  getGatewaySettingsPublic: async () => ({ enabled: gw.enabled, channels: gw.enabled ? ["qris"] : [], banks: [] }),
}));

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const get = (path: string, from?: string, headers: Record<string, string> = {}) =>
  app.request(path, { headers }, from ? peer(from) : undefined);
const cek = (body: unknown, from = "203.0.113.200", headers: Record<string, string> = {}) =>
  app.request(
    "/api/public/cek-tagihan",
    { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) },
    peer(from),
  );

let owner: Client;
let admin: Client;
let kasir: Client;
let pkgPrice: number;
let originalCompany: unknown;
let originalPayment: unknown;
const customerIds: string[] = [];
const subIds: string[] = [];

async function makeSub(opts: {
  n: number;
  name: string;
  phone: string | null;
  status?: "active" | "isolated" | "terminated";
  nextDueDate?: string | null;
  isFasum?: boolean;
}) {
  const [pkg] = await db.select().from(packages).limit(1);
  pkgPrice = pkg!.price;
  const [customer] = await db
    .insert(customers)
    .values({ code: `PUBUJI${opts.n}`, name: opts.name, phone: opts.phone, address: "Jl. Contoh No. 1, Jakarta", nik: "3171000000000001" })
    .returning();
  customerIds.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: opts.status ?? "active",
      isFasum: opts.isFasum ?? false,
      nextDueDate: opts.nextDueDate === undefined ? "2099-01-01" : opts.nextDueDate,
      pppoeUsername: `pub-uji-${opts.n}`,
    })
    .returning();
  subIds.push(sub!.id);
  return { customerId: customer!.id, subId: sub!.id, code: customer!.code };
}

const sample = (subscriptionId: string, ipAddress: string | null, time: Date, online = true) =>
  db.insert(trafficSamples).values({ time, subscriptionId, ipAddress, online, rxBps: 0, txBps: 0 });

let A: Awaited<ReturnType<typeof makeSub>>; // isolir, IP 198.51.100.7 (dikenali)
let B: Awaited<ReturnType<typeof makeSub>>; // aktif, IP 198.51.100.8
let C: Awaited<ReturnType<typeof makeSub>>; // sampel basi
let D: Awaited<ReturnType<typeof makeSub>>; // IP berpindah (sampel terbaru offline)
let E: Awaited<ReturnType<typeof makeSub>>; // berhenti
let F: Awaited<ReturnType<typeof makeSub>>; // tanpa nomor HP
let G: Awaited<ReturnType<typeof makeSub>>; // fasum

beforeAll(async () => {
  [owner, admin, kasir] = await Promise.all([
    loginAs("public-owner@test.local", ["owner"]),
    loginAs("public-admin@test.local", ["admin"]),
    loginAs("public-kasir@test.local", ["kasir"]),
  ]);
  const all = await j(owner("/api/settings"));
  originalCompany = all.company;
  originalPayment = all.payment_instructions;

  A = await makeSub({ n: 1, name: "Budi Santoso", phone: "0812-0000-1234", status: "isolated", nextDueDate: "2026-11-01" });
  B = await makeSub({ n: 2, name: "Siti Aminah", phone: "6281200005678" });
  C = await makeSub({ n: 3, name: "Pelanggan Contoh Tiga", phone: "0812-0000-3333" });
  D = await makeSub({ n: 4, name: "Pelanggan Contoh Empat", phone: "0812-0000-4444" });
  E = await makeSub({ n: 5, name: "Pelanggan Contoh Lima", phone: "0812-0000-5555", status: "terminated" });
  F = await makeSub({ n: 6, name: "Pelanggan Contoh Enam", phone: null });
  G = await makeSub({ n: 7, name: "Kantor Contoh", phone: "0812-0000-7777", isFasum: true, nextDueDate: null });

  await sample(A.subId, "198.51.100.7", ago(2 * MIN));
  await sample(B.subId, "198.51.100.8", ago(1 * MIN));
  await sample(C.subId, "198.51.100.9", ago(2 * 60 * MIN)); // basi (> 30 menit)
  await sample(D.subId, "198.51.100.10", ago(5 * MIN));
  await sample(D.subId, null, ago(1 * MIN), false); // sesi putus: IP .10 tidak lagi miliknya
  await sample(E.subId, "198.51.100.11", ago(1 * MIN));
  await sample(F.subId, "198.51.100.12", ago(1 * MIN));
  await sample(G.subId, "198.51.100.13", ago(1 * MIN));
  // IP di luar rentang pelanggan, walau ada sampelnya
  await sample(F.subId, "203.0.113.50", ago(30_000));
});

afterAll(async () => {
  await owner("/api/settings/company", { method: "PUT", body: originalCompany });
  if (originalPayment) await owner("/api/settings/payment_instructions", { method: "PUT", body: originalPayment });
  await db.delete(trafficSamples).where(inArray(trafficSamples.subscriptionId, subIds));
  await db.delete(subscriptions).where(inArray(subscriptions.id, subIds));
  await db.delete(customers).where(inArray(customers.id, customerIds));
  await pool.end();
});

beforeEach(() => setRateLimitStore(new MemoryRateLimitStore()));
afterEach(() => vi.restoreAllMocks());

describe("resolveIsolirCaller & parseIsolirNets (murni)", () => {
  const nets = parseIsolirNets("198.51.100.0/24");
  const proxies = parseIsolirNets("127.0.0.1");
  const none = parseIsolirNets("");

  it("hanya alamat soket di rentang pelanggan yang dikenali", () => {
    expect(resolveIsolirCaller({ peer: "198.51.100.7", proxies: none, nets })).toBe("198.51.100.7");
    expect(resolveIsolirCaller({ peer: "::ffff:198.51.100.7", proxies: none, nets })).toBe("198.51.100.7");
    expect(resolveIsolirCaller({ peer: "203.0.113.5", proxies: none, nets })).toBeNull();
    expect(resolveIsolirCaller({ peer: null, proxies: none, nets })).toBeNull();
    expect(resolveIsolirCaller({ peer: "198.51.100.7", proxies: none, nets: none })).toBeNull();
  });

  it("header peer hanya dibaca dari proxy terdaftar, dan hasilnya tetap harus di rentang pelanggan", () => {
    expect(resolveIsolirCaller({ peer: "127.0.0.1", peerHeader: "198.51.100.7", proxies, nets })).toBe("198.51.100.7");
    expect(resolveIsolirCaller({ peer: "127.0.0.1", peerHeader: "203.0.113.5", proxies, nets })).toBeNull();
    expect(resolveIsolirCaller({ peer: "127.0.0.1", peerHeader: "bukan-ip", proxies, nets })).toBeNull();
    expect(resolveIsolirCaller({ peer: "127.0.0.1", peerHeader: null, proxies, nets })).toBeNull();
    // peer bukan proxy: header diabaikan sepenuhnya
    expect(resolveIsolirCaller({ peer: "203.0.113.5", peerHeader: "198.51.100.7", proxies, nets })).toBeNull();
    // peer pelanggan langsung + header palsu: yang dinilai tetap alamat soket
    expect(resolveIsolirCaller({ peer: "198.51.100.9", peerHeader: "198.51.100.7", proxies: none, nets })).toBe("198.51.100.9");
  });

  it("konfigurasi terlalu luas atau berkata kunci ditolak", () => {
    for (const bad of ["private", "loopback", "192.0.2.0/24, private", "0.0.0.0/0", "8.0.0.0/7", "::/0"]) {
      expect(() => parseIsolirNets(bad), bad).toThrow();
    }
    expect(() => parseIsolirNets("192.0.2.0/24, 198.51.100.5")).not.toThrow();
    expect(normalizeIp("198.51.100.7")).toBe("198.51.100.7");
  });
});

describe("GET /api/public/isolir", () => {
  it("dapat dibuka tanpa sesi; pelanggan dikenali dari IP sesi PPPoE di rentang pelanggan", async () => {
    const res = await get("/api/public/isolir", "198.51.100.7");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    const body: any = await res.json();
    expect(body.recognized).toBe(true);
    expect(body.customer).toEqual({ name: "Bu*i S.", code: "PUBUJI1" });
    expect(body.services).toHaveLength(1);
    expect(body.services[0]).toMatchObject({ isolated: true, amountDue: pkgPrice, state: "overdue", dueDate: "2026-11-01" });
    expect(body.services[0].daysOverdue).toBeGreaterThan(0);
    expect(body.company.name).toBeTruthy();
  });

  it("respons minimal: tanpa UUID internal, nama utuh, alamat, NIK, atau nomor HP", async () => {
    const text = await (await get("/api/public/isolir", "198.51.100.7")).text();
    expect(text).not.toMatch(UUID);
    for (const secret of ["Budi Santoso", "Santoso", "Jl. Contoh", "3171000000000001", "0812-0000-1234", "081200001234", "pub-uji-1"]) {
      expect(text, secret).not.toContain(secret);
    }
    const keys = Object.keys(JSON.parse(text)).sort();
    expect(keys).toEqual(["company", "customer", "onlinePayUrl", "payment", "recognized", "services", "today", "whatsappUrl"]);
  });

  it("pelanggan aktif & fasum ditampilkan dengan status masing-masing", async () => {
    const b = await j(get("/api/public/isolir", "198.51.100.8"));
    expect(b.customer.name).toBe("Si*i A.");
    expect(b.services[0]).toMatchObject({ isolated: false, amountDue: 0, state: "paid" });
    const g = await j(get("/api/public/isolir", "198.51.100.13"));
    expect(g.services[0]).toMatchObject({ state: "fasum", amountDue: 0 });
  });

  it("pemanggil di luar rentang pelanggan, tanpa soket, atau tanpa sampel = halaman generik", async () => {
    for (const from of ["203.0.113.50", "127.0.0.1", "198.51.100.77", undefined]) {
      const body = await j(get("/api/public/isolir", from));
      expect(body, String(from)).toMatchObject({ recognized: false, customer: null, services: [] });
      expect(JSON.stringify(body)).not.toContain("PUBUJI");
    }
  });

  it("IP sampel basi, sesi sudah putus/berpindah, layanan berhenti: tidak dikenali", async () => {
    for (const from of ["198.51.100.9", "198.51.100.10", "198.51.100.11"]) {
      expect((await j(get("/api/public/isolir", from))).recognized, from).toBe(false);
    }
  });

  it("header X-Forwarded-For, Cf-Connecting-Ip, X-Real-Ip, Forwarded tidak pernah dipakai", async () => {
    const forged = {
      "x-forwarded-for": "198.51.100.7",
      "cf-connecting-ip": "198.51.100.7",
      "x-real-ip": "198.51.100.7",
      forwarded: "for=198.51.100.7",
    };
    // dari peer loopback (dipercaya untuk IP klien umum di tes) maupun peer publik
    for (const from of ["127.0.0.1", "203.0.113.50", "198.51.100.8"]) {
      const body = await j(get("/api/public/isolir", from, forged));
      expect(body.customer?.code ?? null, from).not.toBe("PUBUJI1");
    }
    // peer pelanggan sendiri dengan header palsu: tetap dinilai dari soketnya
    const own = await j(get("/api/public/isolir", "198.51.100.8", forged));
    expect(own.customer.code).toBe("PUBUJI2");
  });

  it("alamat asli dari Caddy (X-Omvi-Isolir-Peer) hanya dipercaya dari peer Caddy", async () => {
    const hdr = { "x-omvi-isolir-peer": "198.51.100.7" };
    expect((await j(get("/api/public/isolir", "127.0.0.1", hdr))).customer.code).toBe("PUBUJI1");
    expect((await j(get("/api/public/isolir", "203.0.113.50", hdr))).recognized).toBe(false);
    expect((await j(get("/api/public/isolir", "127.0.0.1", { "x-omvi-isolir-peer": "203.0.113.50" }))).recognized).toBe(false);
    expect((await j(get("/api/public/isolir", "127.0.0.1", { "x-omvi-isolir-peer": "bukan-ip" }))).recognized).toBe(false);
  });

  it("memuat cara bayar & tautan WhatsApp admin dari pengaturan", async () => {
    const before = await j(get("/api/public/isolir", "198.51.100.7"));
    expect(before.payment).toEqual({ bankAccounts: [], ewallets: [], note: "" });
    expect(before.whatsappUrl).toBeNull();
    // Portal & payment gateway bawaan mati: tidak ada tautan bayar online
    expect(before.onlinePayUrl).toBeNull();

    const company = { ...(originalCompany as object), name: "OMVI Uji", adminWhatsapp: "0812-0000-0001" };
    expect((await owner("/api/settings/company", { method: "PUT", body: company })).status).toBe(200);
    const pay = {
      bankAccounts: [{ bank: "BCA", number: "1234 5678 90", holder: "OMVI Uji" }],
      ewallets: [{ name: "DANA", number: "0812-0000-0002", holder: "OMVI Uji" }],
      note: "Cantumkan ID pelanggan di berita transfer",
    };
    expect((await owner("/api/settings/payment_instructions", { method: "PUT", body: pay })).status).toBe(200);

    const after = await j(get("/api/public/isolir", "198.51.100.7"));
    expect(after.company.name).toBe("OMVI Uji");
    expect(after.payment).toEqual(pay);
    const wa = new URL(after.whatsappUrl);
    expect(wa.origin + wa.pathname).toBe("https://wa.me/6281200000001");
    expect(wa.searchParams.get("text")).toContain("PUBUJI1");
    expect(wa.searchParams.get("text")).not.toContain("Budi");
    // pemanggil tak dikenal: tautan tanpa ID pelanggan
    const unknown = await j(get("/api/public/isolir", "203.0.113.50"));
    expect(new URL(unknown.whatsappUrl).searchParams.get("text")).not.toContain("PUBUJI");
  });

  it("dibatasi laju per IP klien (429 + Retry-After), IP lain tidak terpengaruh", async () => {
    const { limit } = PUBLIC_LIMITS.isolir;
    for (let i = 0; i < limit; i++) expect((await get("/api/public/isolir", "198.51.100.30")).status).toBe(200);
    const blocked = await get("/api/public/isolir", "198.51.100.30");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await blocked.json()).toEqual({ error: expect.stringContaining("Terlalu banyak") });
    expect((await get("/api/public/isolir", "198.51.100.31")).status).toBe(200);
  });
});

describe("POST /api/public/cek-tagihan", () => {
  it("cocok: data tagihan tanpa sesi login; ID tidak peka huruf besar/kecil & spasi", async () => {
    const res = await cek({ customerCode: "  pubuji1 ", phoneLast4: "1234" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body: any = await res.json();
    expect(body.customer).toEqual({ name: "Bu*i S.", code: "PUBUJI1" });
    expect(body.services[0]).toMatchObject({ isolated: true, amountDue: pkgPrice, state: "overdue" });
    expect(JSON.stringify(body)).not.toMatch(UUID);
    for (const secret of ["Santoso", "Jl. Contoh", "3171000000000001", "0812-0000-1234", "6281200005678"]) expect(JSON.stringify(body), secret).not.toContain(secret);
    // nomor tersimpan dalam format 62...: tetap cocok lewat 4 digit terakhir
    expect((await cek({ customerCode: "PUBUJI2", phoneLast4: "5678" })).status).toBe(200);
  });

  it("gagal karena apa pun: satu pesan generik yang sama, status sama", async () => {
    const wrongDigits = await cek({ customerCode: "PUBUJI1", phoneLast4: "9999" });
    const unknownId = await cek({ customerCode: "TIDAKADA9", phoneLast4: "1234" }, "203.0.113.201");
    const noPhone = await cek({ customerCode: "PUBUJI6", phoneLast4: "0000" }, "203.0.113.202");
    const terminated = await cek({ customerCode: "PUBUJI5", phoneLast4: "5555" }, "203.0.113.203");
    const bodies = [];
    for (const r of [wrongDigits, unknownId, noPhone, terminated]) {
      expect(r.status).toBe(404);
      bodies.push(await r.json());
    }
    for (const b of bodies) expect(b).toEqual({ error: CEK_TAGIHAN_ERROR });
  });

  it("input tidak valid ditolak (400) tanpa membocorkan apa pun", async () => {
    for (const bad of [{}, { customerCode: "PUBUJI1" }, { customerCode: "PUBUJI1", phoneLast4: "12" }, { customerCode: "PUBUJI1", phoneLast4: "12ab" }, { customerCode: "", phoneLast4: "1234" }, { customerCode: "x".repeat(41), phoneLast4: "1234" }]) {
      expect((await cek(bad, "203.0.113.210")).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await cek("bukan json", "203.0.113.211", { "content-type": "application/json" })).status).toBe(400);
    expect((await cek({ customerCode: "PUBUJI1", phoneLast4: "1234", pad: "x".repeat(3000) }, "203.0.113.212")).status).toBe(413);
  });

  it("dibatasi laju per IP dan tebakan salah dibatasi per ID pelanggan (semua IP)", async () => {
    const { limit } = PUBLIC_LIMITS.cekTagihan;
    for (let i = 0; i < limit; i++) expect((await cek({ customerCode: "PUBUJI3", phoneLast4: "0000" }, "203.0.113.220")).status).toBe(404);
    const blocked = await cek({ customerCode: "PUBUJI3", phoneLast4: "0000" }, "203.0.113.220");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();

    // ID yang sama ditebak dari banyak IP: setelah batas, bahkan jawaban benar pun ditolak generik
    const perId = PUBLIC_LIMITS.cekTagihanPerId.limit;
    for (let i = 0; i < perId; i++) {
      expect((await cek({ customerCode: "PUBUJI4", phoneLast4: "0000" }, `203.0.114.${i + 1}`)).status).toBe(404);
    }
    const locked = await cek({ customerCode: "PUBUJI4", phoneLast4: "4444" }, "203.0.113.180");
    expect(locked.status).toBe(404);
    expect(await locked.json()).toEqual({ error: CEK_TAGIHAN_ERROR });
    // ID lain tidak terpengaruh
    expect((await cek({ customerCode: "PUBUJI2", phoneLast4: "5678" }, "203.0.113.181")).status).toBe(200);
  });

  it("satu IP penebak tidak mengunci ID pelanggan bagi IP lain; percobaan sah tidak menghabiskan jatah", async () => {
    const perIdIp = PUBLIC_LIMITS.cekTagihanPerIdIp.limit;
    // IP penyerang menghabiskan jatah pasangan (ID, IP)-nya
    for (let i = 0; i < perIdIp; i++) expect((await cek({ customerCode: "PUBUJI1", phoneLast4: "0000" }, "203.0.113.190")).status).toBe(404);
    // IP penyerang kini ditolak walau jawabannya benar (404 generik, atau 429 dari batas per IP)
    expect([404, 429]).toContain((await cek({ customerCode: "PUBUJI1", phoneLast4: "1234" }, "203.0.113.190")).status);
    expect((await cek({ customerCode: "PUBUJI1", phoneLast4: "1234" }, "203.0.113.190")).status).not.toBe(200);
    // pelanggan sah dari IP lain tetap bisa masuk
    expect((await cek({ customerCode: "PUBUJI1", phoneLast4: "1234" }, "203.0.113.191")).status).toBe(200);

    // percobaan berhasil dikembalikan: pelanggan sah bisa mengecek berkali-kali dari satu IP
    const store = new MemoryRateLimitStore();
    setRateLimitStore(store);
    for (let i = 0; i < PUBLIC_LIMITS.cekTagihan.limit; i++) expect((await cek({ customerCode: "PUBUJI2", phoneLast4: "5678" }, "203.0.113.192")).status).toBe(200);
    expect((await store.peek(`cek-tagihan-id:${createHash("sha256").update("PUBUJI2").digest().toString("hex").slice(0, 32)}`)).count).toBe(0);
  });

  it("kegagalan dicatat tanpa data pribadi (tanpa IP, ID pelanggan, nomor HP)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await cek({ customerCode: "PUBUJI1", phoneLast4: "7777" }, "203.0.113.230", { "user-agent": "PenguinUji/1.0" });
    await cek({ customerCode: "tidakada77", phoneLast4: "8888" }, "203.0.113.231");
    expect(warn).toHaveBeenCalledTimes(2);
    for (const [line] of warn.mock.calls) {
      const text = String(line);
      expect(JSON.parse(text)).toMatchObject({ evt: "public.cek_tagihan.gagal", reason: "tidak_cocok" });
      for (const pii of ["PUBUJI1", "pubuji1", "tidakada77", "7777", "8888", "203.0.113", "PenguinUji", "Budi"]) expect(text, pii).not.toContain(pii);
    }
  });

  it("tidak ada log untuk permintaan yang berhasil", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await cek({ customerCode: "PUBUJI2", phoneLast4: "5678" }, "203.0.113.240")).status).toBe(200);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("D18: tombol Bayar online disembunyikan di listener isolir", () => {
  let originalPortal: unknown;
  const setPortal = (enabled: boolean) =>
    db
      .insert(settings)
      .values({ key: "portal", value: { enabled, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true } })
      .onConflictDoUpdate({ target: settings.key, set: { value: { enabled, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true } } });

  beforeAll(async () => {
    const [row] = await db.select().from(settings).where(eq(settings.key, "portal"));
    originalPortal = row?.value;
  });
  afterAll(async () => {
    gw.enabled = false;
    if (originalPortal === undefined) await db.delete(settings).where(eq(settings.key, "portal"));
    else await db.insert(settings).values({ key: "portal", value: originalPortal }).onConflictDoUpdate({ target: settings.key, set: { value: originalPortal } });
  });

  const payUrl = async (res: Response | Promise<Response>) => (await j(res)).onlinePayUrl;
  const cekFrom = (from: string, headers: Record<string, string> = {}) => cek({ customerCode: "pubuji2", phoneLast4: "5678" }, from, headers);

  it("portal dan gateway aktif: listener utama (NPM/tunnel/LAN) mendapat /portal, listener isolir (rentang PPPoE) null", async () => {
    await setPortal(true);
    gw.enabled = true;
    // Listener utama: Caddy meneruskan alamat NPM/tunnel (bukan rentang pelanggan) di X-Omvi-Isolir-Peer
    const main = { "x-omvi-isolir-peer": "192.0.2.5" };
    expect(await payUrl(get("/api/public/isolir", "127.0.0.1", main))).toBe("/portal");
    expect(await payUrl(cekFrom("127.0.0.1", main))).toBe("/portal");
    // Tanpa Caddy (peer publik biasa) juga bukan pelanggan isolir
    expect(await payUrl(get("/api/public/isolir", "203.0.113.50"))).toBe("/portal");

    // Listener isolir :8082: Caddy menulis alamat pelanggan di header yang sama
    const isolir = { "x-omvi-isolir-peer": "198.51.100.7" };
    expect(await payUrl(get("/api/public/isolir", "127.0.0.1", isolir))).toBeNull();
    expect(await payUrl(cekFrom("127.0.0.1", isolir))).toBeNull();
    // Pelanggan lain dalam rentang yang belum dikenali (tanpa sampel) juga null: yang dinilai rentangnya
    expect(await payUrl(get("/api/public/isolir", "127.0.0.1", { "x-omvi-isolir-peer": "198.51.100.200" }))).toBeNull();
    // Soket langsung dari rentang pelanggan (tanpa Caddy) sama
    expect(await payUrl(get("/api/public/isolir", "198.51.100.8"))).toBeNull();
    expect(await payUrl(cekFrom("198.51.100.8"))).toBeNull();
  });

  it("header palsu dari luar tidak menyembunyikan tombol (hanya peer Caddy yang dipercaya)", async () => {
    await setPortal(true);
    gw.enabled = true;
    expect(await payUrl(get("/api/public/isolir", "203.0.113.50", { "x-omvi-isolir-peer": "198.51.100.7" }))).toBe("/portal");
    expect(await payUrl(cekFrom("203.0.113.60", { "x-omvi-isolir-peer": "198.51.100.7" }))).toBe("/portal");
  });

  it("portal atau gateway mati: null di kedua listener", async () => {
    await setPortal(true);
    gw.enabled = false;
    expect(await payUrl(get("/api/public/isolir", "203.0.113.50"))).toBeNull();
    await setPortal(false);
    gw.enabled = true;
    expect(await payUrl(get("/api/public/isolir", "203.0.113.50"))).toBeNull();
    expect(await payUrl(cekFrom("203.0.113.60"))).toBeNull();
  });
});

describe("hanya route publik yang terbuka tanpa sesi", () => {
  const OPEN_PREFIXES = ["/api/auth", "/api/health", "/api/webhooks", "/api/public", "/api/portal"];

  it("setiap route lain menjawab 401 tanpa sesi login", async () => {
    const routes = app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/api") && !OPEN_PREFIXES.some((p) => r.path === p || r.path.startsWith(`${p}/`)));
    expect(routes.length).toBeGreaterThan(100);
    const checked = new Set<string>();
    for (const r of routes) {
      const path = r.path.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "00000000-0000-4000-8000-000000000000").replace(/\*/g, "x");
      const key = `${r.method} ${path}`;
      if (checked.has(key)) continue;
      checked.add(key);
      const res = await app.request(path, { method: r.method, headers: r.method === "GET" ? {} : { "content-type": "application/json" }, body: r.method === "GET" || r.method === "DELETE" ? undefined : "{}" });
      expect(res.status, key).toBe(401);
    }
    // path yang tidak ada di bawah /api juga tidak membocorkan apa pun tanpa sesi
    expect((await app.request("/api/public-lain/x")).status).toBe(401);
    expect((await app.request("/api/customers")).status).toBe(401);
  });

  it("route publik terdaftar hanya yang diharapkan, dan bisa dibuka tanpa sesi", async () => {
    const open = [...new Set(app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/api/public")).map((r) => `${r.method} ${r.path}`))].sort();
    expect(open).toEqual(["GET /api/public/brand", "GET /api/public/company/logo", "GET /api/public/isolir", "POST /api/public/cek-tagihan"]);
    expect((await get("/api/public/isolir", "203.0.113.5")).status).toBe(200);
  });
});

describe("pengaturan payment_instructions", () => {
  const body = { bankAccounts: [{ bank: "BRI", number: "0000 11 222333", holder: "OMVI Uji" }], ewallets: [], note: "Uji" };

  it("terisi bawaan kosong lewat seed", async () => {
    const [row] = await db.select().from(settings).where(eq(settings.key, "payment_instructions"));
    expect(row).toBeDefined();
  });

  it("owner dan admin boleh mengubah (diaudit); kasir tidak; admin tetap tidak boleh mengubah pengaturan lain", async () => {
    expect((await owner("/api/settings/payment_instructions", { method: "PUT", body })).status).toBe(200);
    expect((await admin("/api/settings/payment_instructions", { method: "PUT", body: { ...body, note: "Diubah admin" } })).status).toBe(200);
    expect((await kasir("/api/settings/payment_instructions", { method: "PUT", body })).status).toBe(403);
    expect((await admin("/api/settings/company", { method: "PUT", body: originalCompany })).status).toBe(403);
    expect((await app.request("/api/settings/payment_instructions", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status).toBe(401);
    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "settings.update"), eq(auditLogs.entityId, "payment_instructions")))
      .orderBy(sql`${auditLogs.id} desc`)
      .limit(1);
    expect(audit?.after).toMatchObject({ note: "Diubah admin" });
    // Baca pengaturan hanya admin/NOC/owner (keputusan #130/#153): kasir ditolak
    expect((await kasir("/api/settings")).status).toBe(403);
    const all = await j(admin("/api/settings"));
    expect(all.payment_instructions.note).toBe("Diubah admin");
  });

  it("validasi: nomor harus angka, jumlah dibatasi, bidang wajib", async () => {
    const put = (value: unknown) => admin("/api/settings/payment_instructions", { method: "PUT", body: value });
    expect((await put({ ...body, bankAccounts: [{ bank: "BRI", number: "abc", holder: "X" }] })).status).toBeGreaterThanOrEqual(400);
    expect((await put({ ...body, bankAccounts: [{ bank: "", number: "1234567", holder: "X" }] })).status).toBeGreaterThanOrEqual(400);
    expect((await put({ ...body, bankAccounts: Array.from({ length: 11 }, () => ({ bank: "BRI", number: "1234567", holder: "X" })) })).status).toBeGreaterThanOrEqual(400);
    expect((await put({ ...body, note: "x".repeat(501) })).status).toBeGreaterThanOrEqual(400);
    expect((await put({ ...body, ewallets: [{ name: "DANA", number: "<script>", holder: "X" }] })).status).toBeGreaterThanOrEqual(400);
  });
});

describe("penyimpan batas laju", () => {
  it("MemoryRateLimitStore: jendela tetap, kedaluwarsa, peek tanpa menambah", async () => {
    let now = 1_000_000;
    const store = new MemoryRateLimitStore(() => now);
    expect((await store.hit("k", 10)).count).toBe(1);
    expect((await store.hit("k", 10)).count).toBe(2);
    expect((await store.peek("k")).count).toBe(2);
    expect((await store.peek("lain")).count).toBe(0);
    await store.undo("k");
    expect((await store.peek("k")).count).toBe(1);
    await store.undo("tak-ada");
    expect((await store.peek("tak-ada")).count).toBe(0);
    await store.undo("k");
    await store.undo("k");
    expect((await store.peek("k")).count).toBe(0);
    expect((await store.hit("k", 10)).count).toBe(1);
    now += 10_001;
    expect((await store.peek("k")).count).toBe(0);
    expect((await store.hit("k", 10)).count).toBe(1);
  });

  it("ValkeyRateLimitStore: menghitung dengan TTL di Valkey; jatuh ke memori bila Valkey tak terjangkau", async () => {
    const prefix = `omvi_apitest_rl_${Date.now()}:`;
    const store = new ValkeyRateLimitStore(env.REDIS_URL, prefix);
    const probe = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
    probe.on("error", () => {});
    try {
      expect((await store.hit("uji", 30)).count).toBe(1);
      const second = await store.hit("uji", 30);
      expect(second.count).toBe(2);
      expect(second.ttlSec).toBeGreaterThan(0);
      expect(second.ttlSec).toBeLessThanOrEqual(30);
      expect((await store.peek("uji")).count).toBe(2);
      await store.undo("uji");
      expect((await store.peek("uji")).count).toBe(1);
      await store.undo("tak-ada");
      expect(await probe.exists(`${prefix}tak-ada`)).toBe(0);
      const ttl = await probe.ttl(`${prefix}uji`);
      expect(ttl).toBeGreaterThan(0);
    } finally {
      await probe.del(`${prefix}uji`);
      probe.disconnect();
      store.close();
    }
    const dead = new ValkeyRateLimitStore("redis://127.0.0.1:1", "x:");
    try {
      expect((await dead.hit("k", 10)).count).toBe(1);
      expect((await dead.hit("k", 10)).count).toBe(2);
      expect((await dead.peek("k")).count).toBe(2);
      await dead.undo("k");
      expect((await dead.peek("k")).count).toBe(1);
    } finally {
      dead.close();
    }
  });
});
