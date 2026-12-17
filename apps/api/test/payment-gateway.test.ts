/**
 * Uji payment gateway QRIS / virtual account terhadap database uji `<db>_test`.
 * Tidak ada HTTP sungguhan: provider simulator berjalan lokal, Midtrans & Xendit memakai fetch palsu
 * (setGatewayFetch) yang menolak URL di luar host provider yang dikenal. Aksi jaringan MikroTik di-mock.
 * Data fiktif: "Pelanggan Contoh Gateway N", kode TSTG..., kunci SB-Mid-server-TESTKEY..., email @test.local.
 */
import { createHash, randomUUID } from "node:crypto";
import { addDays, todayLocal } from "@omvi/core";
import { and, asc, eq, inArray, sql } from "@omvi/db";
import {
  auditLogs,
  cashAccounts,
  cashTransactions,
  cashCategories,
  customers,
  messageOutbox,
  packages,
  payments,
  paymentGatewayCharges,
  paymentGatewayCredentials,
  paymentGatewayEvents,
  paymentGatewayReconciliations,
  settings,
  subscriptions,
} from "@omvi/db/schema";
import {
  buildSimulatorWebhook,
  MIDTRANS_BASE_URL,
  SIMULATOR_SIGNATURE_HEADER,
  XENDIT_BASE_URL,
  XENDIT_TOKEN_HEADER,
  type FetchLike,
} from "@omvi/payment-gateway";
import { expireDueCharges, pollPendingCharges } from "@omvi/payment-gateway/jobs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { createSecretBox } from "../src/lib/secrets";
import { webOrigins } from "../src/env";
import type { NetworkActionRequest } from "../src/services/network-actions";
import { createGatewayCheckout, ensureSimulatorSecret, getGatewaySettingsPublic, setGatewayFetch } from "../src/services/payment-gateway";
import { recordPayment } from "../src/services/payments";
import { j, loginAs, type Client } from "./finance-helpers";

const net = vi.hoisted(() => ({ calls: [] as NetworkActionRequest[] }));
vi.mock("../src/services/network-actions", () => ({
  enqueueNetworkAction: async (req: NetworkActionRequest) => {
    net.calls.push(req);
  },
}));

const ORIGIN = webOrigins[0]!;
const today = todayLocal();
const MID_KEY = "SB-Mid-server-TESTKEY0000000001";
const XND_KEY = "xnd_development_TESTKEY0000000001";
const XND_TOKEN = "callback-token-uji-gateway-1";
const sha512 = (s: string) => createHash("sha512").update(s).digest("hex");

let owner: Client;
let admin: Client;
let kasir: Client;
let teknisi: Client;
let sales: Client;
let noc: Client;
let pkg: { id: string; price: number };
let gwAccount: string;
let cashAccount: string;
let originalSetting: unknown;
let originalCompany: unknown;

let seq = 0;
async function makeSubscription(opts: { status?: "active" | "isolated" | "terminated"; nextDueDate?: string | null; isolatedSince?: string | null } = {}) {
  seq += 1;
  const code = `TSTG${String(seq).padStart(3, "0")}`;
  const [customer] = await db
    .insert(customers)
    .values({ code, name: `Pelanggan Contoh Gateway ${seq}`, phone: `62812000${String(5000 + seq)}`, address: `Jl. Contoh Gateway No. ${seq}` })
    .returning();
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg.id,
      status: opts.status ?? "active",
      pppoeUsername: code,
      psbDate: addDays(today, -120),
      activatedAt: new Date(),
      nextDueDate: opts.nextDueDate === undefined ? addDays(today, 5) : opts.nextDueDate,
      isolatedSince: opts.isolatedSince ?? null,
    })
    .returning();
  return { customerId: customer!.id, subscriptionId: sub!.id, code };
}

const loadSub = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
const loadCharge = async (id: string) => (await db.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.id, id)))[0]!;
const paymentsOf = (subscriptionId: string) => db.select().from(payments).where(eq(payments.subscriptionId, subscriptionId));

async function putGateway(patch: Record<string, unknown> = {}) {
  const res = await owner("/api/settings/payment_gateway", {
    method: "PUT",
    body: {
      provider: "simulator",
      environment: "sandbox",
      channels: { qris: true, va: true },
      banks: ["BCA", "BNI", "BRI", "MANDIRI"],
      cashAccountId: gwAccount,
      expiryMinutes: 60,
      adminFee: 0,
      recordProviderFee: false,
      providerFee: { qris: { fixed: 0, percentBps: 0 }, va: { fixed: 0, percentBps: 0 } },
      pollAfterMinutes: 15,
      ...patch,
    },
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function checkout(client: Client, subscriptionId: string, over: Record<string, unknown> = {}) {
  const res = await client("/api/payment-gateway/checkout", { method: "POST", body: { subscriptionId, periods: 1, channel: "qris", ...over } });
  return { res, body: (await res.clone().json()) as any };
}

/** Buat charge simulator lewat endpoint lalu kembalikan barisnya. */
async function newCharge(subscriptionId: string, over: Record<string, unknown> = {}) {
  const { res, body } = await checkout(kasir, subscriptionId, over);
  expect(res.status, JSON.stringify(body)).toBeLessThan(300);
  return loadCharge(body.checkout.checkoutId as string);
}

async function simWebhook(charge: { externalId: string; amount: number }, over: { status?: "paid" | "expired" | "failed" | "pending"; amount?: number | null; eventId?: string; badSignature?: boolean; externalId?: string } = {}) {
  const secret = await ensureSimulatorSecret("sandbox");
  const { body, signature } = buildSimulatorWebhook(
    {
      eventId: over.eventId ?? randomUUID(),
      externalId: over.externalId ?? charge.externalId,
      status: over.status ?? "paid",
      amount: over.amount === undefined ? charge.amount : over.amount,
      paidAt: new Date(),
    },
    secret,
  );
  return app.request("/api/webhooks/payments/simulator", {
    method: "POST",
    headers: { "content-type": "application/json", [SIMULATOR_SIGNATURE_HEADER]: over.badSignature ? `sha256=${"0".repeat(64)}` : signature },
    body,
  });
}

beforeAll(async () => {
  owner = await loginAs("gw", ["owner"]);
  admin = await loginAs("gw", ["admin"]);
  kasir = await loginAs("gw", ["kasir"]);
  teknisi = await loginAs("gw", ["teknisi"]);
  sales = await loginAs("gw", ["sales"]);
  noc = await loginAs("gw", ["noc"]);
  const [p] = await db.select({ id: packages.id, price: packages.price }).from(packages).where(eq(packages.name, "15 Mbps"));
  pkg = p!;
  const [bank] = await db.insert(cashAccounts).values({ name: "Rekening Gateway Uji", type: "bank", openingBalance: 0 }).returning();
  gwAccount = bank!.id;
  // sama seperti pilihan kas tunai bawaan API (aktif, tertua dulu); berkas tes lain menambah akun kas di DB bersama
  cashAccount = (await db.select().from(cashAccounts).where(and(eq(cashAccounts.type, "cash"), eq(cashAccounts.active, true))).orderBy(asc(cashAccounts.createdAt), asc(cashAccounts.name)))[0]!.id;
  originalSetting = (await db.select().from(settings).where(eq(settings.key, "payment_gateway")))[0]?.value;
  await putGateway();
  // {{info_rekening}} wajib terisi untuk template KONFIRMASI_BAYAR; dikembalikan di afterAll
  originalCompany = (await j(owner("/api/settings"))).company;
  const company = await owner("/api/settings/company", { method: "PUT", body: { name: "OMVI Uji Gateway", bankInfo: "BANK UJI 0000-0000 a.n. Pemilik Contoh", phone: "081200000000" } });
  expect(company.status).toBe(200);
});

afterEach(() => {
  setGatewayFetch(null);
  net.calls.length = 0;
});

afterAll(async () => {
  await db.delete(paymentGatewayCredentials).where(inArray(paymentGatewayCredentials.provider, ["midtrans", "xendit"]));
  if (originalSetting) await owner("/api/settings/payment_gateway", { method: "PUT", body: originalSetting });
  if (originalCompany) await owner("/api/settings/company", { method: "PUT", body: originalCompany });
  await pool.end();
});

// ---------------------------------------------------------------------------
describe("pengaturan & hak akses", () => {
  it("bawaan seed: provider none (mati) dan isi publik tidak aktif", async () => {
    const seeded = originalSetting as { provider?: string } | undefined;
    // Database uji baru di-seed: pengaturan belum diubah siapa pun sebelum beforeAll file ini
    expect(seeded?.provider ?? "none").toBe("none");
  });

  it("hanya owner/super admin yang boleh mengubah pengaturan; akun kas tunai ditolak", async () => {
    const body = { provider: "simulator", cashAccountId: gwAccount };
    expect((await admin("/api/settings/payment_gateway", { method: "PUT", body })).status).toBe(403);
    expect((await kasir("/api/settings/payment_gateway", { method: "PUT", body })).status).toBe(403);
    const cash = await owner("/api/settings/payment_gateway", { method: "PUT", body: { provider: "simulator", cashAccountId: cashAccount } });
    expect(cash.status).toBe(400);
    expect((await j(cash)).error).toMatch(/bukan kas tunai/);
    const invalid = await owner("/api/settings/payment_gateway", { method: "PUT", body: { provider: "bitcoin" } });
    expect(invalid.status).toBeGreaterThanOrEqual(400);
  });

  it("endpoint staf: kasir & admin boleh melihat; teknisi, sales, NOC ditolak; tanpa login 401", async () => {
    const sub = (await makeSubscription()).subscriptionId;
    for (const client of [teknisi, sales, noc]) {
      expect((await client("/api/payment-gateway/public-settings")).status).toBe(403);
      expect((await client("/api/payment-gateway/charges")).status).toBe(403);
      expect((await client("/api/payment-gateway/summary")).status).toBe(403);
      expect((await client("/api/payment-gateway/review")).status).toBe(403);
      expect((await client(`/api/payment-gateway/pending?subscriptionId=${sub}`)).status).toBe(403);
      expect((await client("/api/payment-gateway/checkout", { method: "POST", body: { subscriptionId: sub, channel: "qris" } })).status).toBe(403);
    }
    expect((await kasir("/api/payment-gateway/charges")).status).toBe(200);
    expect((await admin("/api/payment-gateway/charges")).status).toBe(200);
    const anon = await app.request("/api/payment-gateway/charges", { headers: { origin: ORIGIN } });
    expect(anon.status).toBe(401);
  });

  it("tindakan keuangan hanya admin: kasir tidak boleh posting, menutup, rekonsiliasi, atau konfigurasi", async () => {
    const id = randomUUID();
    expect((await kasir(`/api/payment-gateway/charges/${id}/post`, { method: "POST" })).status).toBe(403);
    expect((await kasir(`/api/payment-gateway/charges/${id}/dismiss`, { method: "POST", body: { note: "uji uji" } })).status).toBe(403);
    expect((await kasir(`/api/payment-gateway/charges/${id}/simulate`, { method: "POST", body: {} })).status).toBe(403);
    expect((await kasir(`/api/payment-gateway/events/${id}/resolve`, { method: "POST", body: { note: "uji uji" } })).status).toBe(403);
    expect((await kasir("/api/payment-gateway/reconciliations")).status).toBe(403);
    expect((await kasir("/api/payment-gateway/reconciliations/run", { method: "POST", body: {} })).status).toBe(403);
    expect((await kasir("/api/payment-gateway/config")).status).toBe(403);
    expect((await admin("/api/payment-gateway/config")).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
describe("checkout", () => {
  it("getGatewaySettingsPublic: kanal & bank sesuai pengaturan, mati bila provider none", async () => {
    expect(await getGatewaySettingsPublic()).toEqual({
      enabled: true,
      channels: ["qris", "va"],
      banks: [
        { code: "BCA", name: "BCA" },
        { code: "BNI", name: "BNI" },
        { code: "BRI", name: "BRI" },
        { code: "MANDIRI", name: "Mandiri" },
      ],
    });
    await putGateway({ provider: "none" });
    expect(await getGatewaySettingsPublic()).toEqual({ enabled: false, channels: [], banks: [] });
    const sub = (await makeSubscription()).subscriptionId;
    const off = await checkout(kasir, sub);
    expect(off.res.status).toBe(409);
    expect(off.body.error).toMatch(/belum diaktifkan/);
    await putGateway({ channels: { qris: true, va: false } });
    expect(await getGatewaySettingsPublic()).toMatchObject({ enabled: true, channels: ["qris"], banks: [] });
    await putGateway();
  });

  it("QRIS: nominal = harga paket x periode, charge pending tersimpan, QR dikembalikan", async () => {
    const s = await makeSubscription();
    const { res, body } = await checkout(kasir, s.subscriptionId, { periods: 2 });
    expect(res.status).toBe(201);
    expect(body.checkout).toMatchObject({ provider: "simulator", channel: "qris", amount: pkg.price * 2, adminFee: 0, reused: false });
    expect(body.checkout.qrString).toContain("SIMULATOR-QRIS|OMVI-");
    expect(body.checkout.vaNumber).toBeUndefined();
    const row = await loadCharge(body.checkout.checkoutId);
    expect(row).toMatchObject({ status: "pending", subscriptionId: s.subscriptionId, periods: 2, baseAmount: pkg.price * 2, amount: pkg.price * 2, requestSource: "staff", environment: "sandbox" });
    expect(row.externalId).toMatch(/^OMVI-[0-9A-F]{20}$/);
    expect(row.dueDateAtCreation).toBe(addDays(today, 5));
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "gateway.charge_create"), eq(auditLogs.entityId, row.id)));
    expect(audit).toHaveLength(1);
  });

  it("VA: bank wajib & harus ada di pengaturan; nomor VA dikembalikan", async () => {
    const s = await makeSubscription();
    const noBank = await checkout(kasir, s.subscriptionId, { channel: "va" });
    expect(noBank.res.status).toBe(400);
    const wrong = await checkout(kasir, s.subscriptionId, { channel: "va", bankCode: "CIMB" });
    expect(wrong.res.status).toBe(400);
    expect(wrong.body.error).toMatch(/tidak tersedia/);
    const ok = await checkout(kasir, s.subscriptionId, { channel: "va", bankCode: "bca" });
    expect(ok.res.status).toBe(201);
    expect(ok.body.checkout).toMatchObject({ channel: "va", bankCode: "BCA" });
    expect(ok.body.checkout.vaNumber).toMatch(/^8808\d{12}$/);
  });

  it("biaya admin ditambahkan ke tagihan; masa berlaku mengikuti pengaturan", async () => {
    await putGateway({ adminFee: 2500, expiryMinutes: 30 });
    try {
      const s = await makeSubscription();
      const { body } = await checkout(kasir, s.subscriptionId);
      expect(body.checkout).toMatchObject({ amount: pkg.price + 2500, adminFee: 2500 });
      const row = await loadCharge(body.checkout.checkoutId);
      expect(row).toMatchObject({ baseAmount: pkg.price, adminFee: 2500, amount: pkg.price + 2500 });
      const minutes = (row.expiresAt.getTime() - row.createdAt.getTime()) / 60_000;
      expect(minutes).toBeGreaterThan(29);
      expect(minutes).toBeLessThan(31);
    } finally {
      await putGateway();
    }
  });

  it("QR/VA yang masih berlaku dengan pilihan sama dipakai ulang; batas tagihan terbuka per layanan", async () => {
    const s = await makeSubscription();
    const first = await checkout(kasir, s.subscriptionId, { periods: 1 });
    const again = await checkout(kasir, s.subscriptionId, { periods: 1 });
    expect(again.res.status).toBe(200);
    expect(again.body.checkout).toMatchObject({ checkoutId: first.body.checkout.checkoutId, reused: true });
    // Periode berbeda = tagihan baru; sampai batas 5
    for (const periods of [2, 3, 4, 5]) expect((await checkout(kasir, s.subscriptionId, { periods })).res.status).toBe(201);
    const over = await checkout(kasir, s.subscriptionId, { periods: 6 });
    expect(over.res.status).toBe(409);
    expect(over.body.error).toMatch(/menunggu bayar/);
  });

  it("validasi: layanan tidak ada, berhenti, periode & kanal tidak valid", async () => {
    expect((await checkout(kasir, randomUUID())).res.status).toBe(404);
    const dead = await makeSubscription({ status: "terminated" });
    const t = await checkout(kasir, dead.subscriptionId);
    expect(t.res.status).toBe(400);
    expect(t.body.error).toMatch(/berhenti/);
    const s = await makeSubscription();
    expect((await checkout(kasir, s.subscriptionId, { periods: 0 })).res.status).toBe(400);
    expect((await checkout(kasir, s.subscriptionId, { periods: 13 })).res.status).toBe(400);
    expect((await checkout(kasir, s.subscriptionId, { channel: "kartu" })).res.status).toBe(400);
    expect((await checkout(kasir, "bukan-uuid")).res.status).toBe(400);
  });

  it("createGatewayCheckout dari portal (tanpa staf) tercatat sebagai request portal", async () => {
    const s = await makeSubscription();
    const result = await createGatewayCheckout({ subscriptionId: s.subscriptionId, periods: 1, channel: "qris", actor: { userId: null, label: "Portal pelanggan" } });
    expect(result).toMatchObject({ provider: "simulator", channel: "qris", amount: pkg.price });
    expect(result.qrString).toBeTruthy();
    expect((await loadCharge(result.checkoutId)).requestSource).toBe("portal");
  });

  it("GET /pending menampilkan tagihan yang menunggu untuk layanan (peringatan kasir)", async () => {
    const s = await makeSubscription();
    expect((await j(kasir(`/api/payment-gateway/pending?subscriptionId=${s.subscriptionId}`))).items).toHaveLength(0);
    const charge = await newCharge(s.subscriptionId);
    const pending = await j(kasir(`/api/payment-gateway/pending?subscriptionId=${s.subscriptionId}`));
    expect(pending.items.map((c: { id: string }) => c.id)).toEqual([charge.id]);
    expect((await kasir("/api/payment-gateway/pending?subscriptionId=bukan-uuid")).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
describe("webhook simulator: tanda tangan & idempotensi", () => {
  it("provider tidak dikenal 404; tanda tangan salah/kosong 401; isi tidak lengkap 400", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    expect((await app.request("/api/webhooks/payments/paypal", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await simWebhook(charge, { badSignature: true })).status).toBe(401);
    const none = await app.request("/api/webhooks/payments/simulator", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(none.status).toBe(401);
    const secret = await ensureSimulatorSecret("sandbox");
    const body = JSON.stringify({ hello: "world" });
    const sig = `sha256=${createHash("sha256").update(body).digest("hex")}`; // bukan HMAC dengan rahasia
    const wrongKey = await app.request("/api/webhooks/payments/simulator", { method: "POST", headers: { [SIMULATOR_SIGNATURE_HEADER]: sig }, body });
    expect(wrongKey.status).toBe(401);
    const { createHmac } = await import("node:crypto");
    const hmac = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    const incomplete = await app.request("/api/webhooks/payments/simulator", { method: "POST", headers: { [SIMULATOR_SIGNATURE_HEADER]: hmac }, body });
    expect(incomplete.status).toBe(400);
    // Tidak ada yang berubah
    expect((await loadCharge(charge.id)).status).toBe("pending");
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);
  });

  it("pembayaran lunas: satu pembayaran gateway, kas masuk, jatuh tempo maju, charge paid, konfirmasi dibuat", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 5) });
    const charge = await newCharge(s.subscriptionId);
    const res = await simWebhook(charge);
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ ok: true, result: "paid" });

    const paid = await loadCharge(charge.id);
    expect(paid).toMatchObject({ status: "paid" });
    expect(paid.paymentId).toBeTruthy();
    const list = await paymentsOf(s.subscriptionId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ method: "gateway", source: "gateway", amount: pkg.price, cashAccountId: gwAccount, idempotencyKey: `gateway:simulator:${charge.externalId}`, cashierStaffId: null });
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 35));
    const cash = await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, list[0]!.id)));
    expect(cash).toHaveLength(1);
    expect(cash[0]).toMatchObject({ direction: "in", amount: pkg.price, accountId: gwAccount });
    // Konfirmasi WhatsApp lewat alur yang sama dengan kasir (pesan manual karena kirim otomatis mati)
    const msg = await db.select().from(messageOutbox).where(eq(messageOutbox.dedupeKey, `payment:${list[0]!.id}:konfirmasi`));
    expect(msg).toHaveLength(1);
    expect(msg[0]!.body).toContain("Gateway");
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "gateway.charge_paid"), eq(auditLogs.entityId, charge.id)));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorLabel).toMatch(/Payment gateway/);
  });

  it("webhook yang sama dua kali (replay) dan event lain untuk charge lunas -> tetap satu pembayaran", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    const eventId = `evt-${randomUUID()}`;
    expect((await j(simWebhook(charge, { eventId }))).result).toBe("paid");
    expect((await j(simWebhook(charge, { eventId }))).result).toBe("duplicate");
    expect((await j(simWebhook(charge, { eventId: `evt-${randomUUID()}` }))).result).toBe("already_paid");
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);
    const events = await db.select().from(paymentGatewayEvents).where(eq(paymentGatewayEvents.externalId, charge.externalId));
    expect(events.map((e) => e.result).sort()).toEqual(["already_paid", "paid"]);
    expect((await db.select().from(paymentGatewayEvents).where(eq(paymentGatewayEvents.eventId, eventId)))[0]!.payloadHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("dua webhook bersamaan -> hanya satu pembayaran dan dua event tercatat", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    const [a, b] = await Promise.all([simWebhook(charge), simWebhook(charge)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);
    expect((await loadCharge(charge.id)).status).toBe("paid");
  });

  it("layanan isolir: dibuka lewat jaringan tepat satu kali setelah commit, walau webhook dikirim ulang", async () => {
    const s = await makeSubscription({ status: "isolated", isolatedSince: addDays(today, -10), nextDueDate: addDays(today, -15) });
    const charge = await newCharge(s.subscriptionId);
    const eventId = `evt-${randomUUID()}`;
    await simWebhook(charge, { eventId });
    await simWebhook(charge, { eventId });
    await simWebhook(charge, { eventId: `evt-${randomUUID()}` });
    expect(net.calls).toEqual([{ action: "restore", subscriptionId: s.subscriptionId, reason: "payment", actorUserId: null }]);
    const sub = await loadSub(s.subscriptionId);
    expect(sub.status).toBe("active");
    expect(sub.isolatedSince).toBeNull();
  });

  it("charge tidak ikut menggandakan restore saat nominal tidak cocok (tidak ada posting)", async () => {
    const s = await makeSubscription({ status: "isolated", isolatedSince: addDays(today, -3), nextDueDate: addDays(today, -5) });
    const charge = await newCharge(s.subscriptionId);
    await simWebhook(charge, { amount: charge.amount - 1 });
    expect(net.calls).toHaveLength(0);
    expect((await loadSub(s.subscriptionId)).status).toBe("isolated");
  });

  it("nominal berbeda -> tinjauan, TIDAK diposting; staf menutup dengan catatan, tidak bisa diposting lagi", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    const res = await simWebhook(charge, { amount: charge.amount - 10_000 });
    expect(await j(res)).toMatchObject({ result: "review" });
    const held = await loadCharge(charge.id);
    expect(held).toMatchObject({ status: "review", reviewReason: "amount_mismatch", paymentId: null });
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 5));

    const queue = await j(kasir("/api/payment-gateway/review"));
    expect(queue.charges.map((c: { id: string }) => c.id)).toContain(charge.id);
    expect((await admin(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" })).status).toBe(409);
    expect((await admin(`/api/payment-gateway/charges/${charge.id}/dismiss`, { method: "POST", body: { note: "" } })).status).toBe(400);
    const closed = await admin(`/api/payment-gateway/charges/${charge.id}/dismiss`, { method: "POST", body: { note: "Dana dikembalikan ke pelanggan" } });
    expect(closed.status).toBe(200);
    expect(await j(closed)).toMatchObject({ status: "failed", resolutionNote: "Dana dikembalikan ke pelanggan" });
    const after = await j(kasir("/api/payment-gateway/review"));
    expect(after.charges.map((c: { id: string }) => c.id)).not.toContain(charge.id);
    expect((await admin(`/api/payment-gateway/charges/${charge.id}/dismiss`, { method: "POST", body: { note: "sekali lagi" } })).status).toBe(409);
  });

  it("nominal kosong pada notifikasi -> tinjauan; nominal lebih besar juga", async () => {
    const s = await makeSubscription();
    const a = await newCharge(s.subscriptionId);
    await simWebhook(a, { amount: null });
    expect((await loadCharge(a.id)).reviewReason).toBe("amount_mismatch");
    const b = await newCharge(s.subscriptionId, { periods: 2 });
    await simWebhook(b, { amount: b.amount + 1 });
    expect((await loadCharge(b.id)).reviewReason).toBe("amount_mismatch");
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);
  });

  it("referensi tidak dikenal: dicatat, tidak ada pembayaran, muncul di tinjauan dan bisa ditandai selesai", async () => {
    const res = await simWebhook({ externalId: "OMVI-TIDAKADA00000000000", amount: 1000 }, { externalId: "OMVI-TIDAKADA00000000000" });
    expect(await j(res)).toMatchObject({ result: "unknown_charge" });
    const queue = await j(admin("/api/payment-gateway/review"));
    const ev = queue.unknownEvents.find((e: { externalId: string }) => e.externalId === "OMVI-TIDAKADA00000000000");
    expect(ev).toBeTruthy();
    expect((await admin(`/api/payment-gateway/events/${ev.id}/resolve`, { method: "POST", body: { note: "Bukan milik kami" } })).status).toBe(200);
    expect((await admin(`/api/payment-gateway/events/${ev.id}/resolve`, { method: "POST", body: { note: "Bukan milik kami" } })).status).toBe(409);
    expect((await admin(`/api/payment-gateway/events/${randomUUID()}/resolve`, { method: "POST", body: { note: "Bukan milik kami" } })).status).toBe(404);
  });

  it("notifikasi kedaluwarsa & gagal mengubah charge pending saja", async () => {
    const s = await makeSubscription();
    const a = await newCharge(s.subscriptionId);
    expect((await j(simWebhook(a, { status: "expired" }))).result).toBe("expired");
    expect((await loadCharge(a.id)).status).toBe("expired");
    const b = await newCharge(s.subscriptionId, { periods: 2 });
    expect((await j(simWebhook(b, { status: "failed" }))).result).toBe("failed");
    expect((await loadCharge(b.id)).status).toBe("failed");
    const c = await newCharge(s.subscriptionId, { periods: 3 });
    expect((await j(simWebhook(c, { status: "pending" }))).result).toBe("pending");
    await simWebhook(c);
    expect((await j(simWebhook(c, { status: "expired" }))).result).toBe("ignored");
    expect((await loadCharge(c.id)).status).toBe("paid");
  });

  it("badan webhook terlalu besar ditolak (413)", async () => {
    const res = await app.request("/api/webhooks/payments/simulator", { method: "POST", headers: { [SIMULATOR_SIGNATURE_HEADER]: "sha256=00" }, body: "x".repeat(70 * 1024) });
    expect(res.status).toBe(413);
  });

  it("lingkungan berbeda dengan tagihan -> tinjauan (environment_mismatch)", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await db.update(paymentGatewayCharges).set({ environment: "production" }).where(eq(paymentGatewayCharges.id, charge.id));
    await simWebhook(charge);
    expect(await loadCharge(charge.id)).toMatchObject({ status: "review", reviewReason: "environment_mismatch" });
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("kedaluwarsa dan pembayaran terlambat", () => {
  it("job kedaluwarsa menandai charge pending yang lewat masa berlaku", async () => {
    const s = await makeSubscription();
    const old = await newCharge(s.subscriptionId);
    const fresh = await newCharge(s.subscriptionId, { periods: 2 });
    await db.update(paymentGatewayCharges).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(paymentGatewayCharges.id, old.id));
    const out = await expireDueCharges(db);
    expect(out.expired).toBeGreaterThanOrEqual(1);
    expect((await loadCharge(old.id)).status).toBe("expired");
    expect((await loadCharge(fresh.id)).status).toBe("pending");
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.action, "gateway.charge_expired"), eq(auditLogs.entityId, old.id)))).length).toBe(1);
    expect((await expireDueCharges(db)).expired).toBe(0);
  });

  it("charge kedaluwarsa yang dibayar belakangan tetap diposting bila periode belum dibayar di kasir", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await db.update(paymentGatewayCharges).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(paymentGatewayCharges.id, charge.id));
    await expireDueCharges(db);
    expect((await loadCharge(charge.id)).status).toBe("expired");
    expect((await j(simWebhook(charge))).result).toBe("paid");
    expect((await loadCharge(charge.id)).status).toBe("paid");
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);
  });

  it("kedaluwarsa lalu dibayar, tetapi periode sama sudah dibayar kasir -> tinjauan; admin dapat memposting sebagai bayar di muka", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await db.update(paymentGatewayCharges).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(paymentGatewayCharges.id, charge.id));
    await expireDueCharges(db);
    // Kasir mencatat pembayaran tunai periode yang sama sesudah checkout
    const viaService = await db.transaction((tx) =>
      recordPayment(tx, { subscriptionId: s.subscriptionId, method: "cash", source: "cashier", idempotencyKey: `kasir-${randomUUID()}`, actor: { userId: null, label: "Kasir Uji", staffId: null } }),
    );
    expect(viaService.replayed).toBe(false);
    const due = (await loadSub(s.subscriptionId)).nextDueDate;

    const res = await simWebhook(charge);
    expect(await j(res)).toMatchObject({ result: "review" });
    expect(await loadCharge(charge.id)).toMatchObject({ status: "review", reviewReason: "period_paid" });
    expect((await paymentsOf(s.subscriptionId)).filter((p) => p.source === "gateway")).toHaveLength(0);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(due);
    expect((await kasir(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" })).status).toBe(403);

    const posted = await admin(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" });
    expect(posted.status, await posted.clone().text()).toBe(200);
    expect(await loadCharge(charge.id)).toMatchObject({ status: "paid" });
    expect((await paymentsOf(s.subscriptionId)).filter((p) => p.source === "gateway")).toHaveLength(1);
    expect((await admin(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" })).status).toBe(409);
  });

  it("layanan berhenti setelah checkout -> tinjauan post_failed, tidak diposting", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await db.update(subscriptions).set({ status: "terminated" }).where(eq(subscriptions.id, s.subscriptionId));
    const res = await simWebhook(charge);
    expect(res.status).toBe(200);
    expect(await loadCharge(charge.id)).toMatchObject({ status: "review", reviewReason: "post_failed" });
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);
    const ev = (await db.select().from(paymentGatewayEvents).where(eq(paymentGatewayEvents.externalId, charge.externalId)))[0]!;
    expect(ev.result).toBe("review");
  });
});

// ---------------------------------------------------------------------------
describe("biaya admin & biaya provider di buku kas", () => {
  it("biaya admin masuk sebagai kas masuk terpisah, biaya provider sebagai pengeluaran; pembayaran = tagihan dasar", async () => {
    await putGateway({ adminFee: 2500, recordProviderFee: true, providerFee: { qris: { fixed: 0, percentBps: 70 }, va: { fixed: 4000, percentBps: 0 } } });
    try {
      const s = await makeSubscription();
      const charge = await newCharge(s.subscriptionId);
      expect(charge).toMatchObject({ amount: pkg.price + 2500, providerFee: Math.round(((pkg.price + 2500) * 70) / 10_000) });
      await simWebhook(charge);
      const paid = await loadCharge(charge.id);
      const payment = (await paymentsOf(s.subscriptionId))[0]!;
      expect(payment.amount).toBe(pkg.price);
      const rows = await db.select({ tx: cashTransactions, key: cashCategories.systemKey }).from(cashTransactions).innerJoin(cashCategories, eq(cashCategories.id, cashTransactions.categoryId)).where(eq(cashTransactions.refId, paid.id));
      const byKey = Object.fromEntries(rows.map((r) => [r.key, r.tx]));
      expect(byKey.gateway_admin_fee).toMatchObject({ direction: "in", amount: 2500, accountId: gwAccount, refType: "gateway_charge" });
      expect(byKey.gateway_fee).toMatchObject({ direction: "out", amount: charge.providerFee, accountId: gwAccount, refType: "gateway_charge" });
      // Baris kas dari modul gateway tidak bisa dikoreksi dari buku kas
      const reverse = await admin(`/api/finance/transactions/${byKey.gateway_fee!.id}/reverse`, { method: "POST", body: { reason: "uji koreksi" } });
      expect(reverse.status).toBe(409);
    } finally {
      await putGateway();
    }
  });

  it("biaya provider tidak dicatat bila pengaturan mati", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    expect(charge.providerFee).toBe(0);
    await simWebhook(charge);
    const rows = await db.select().from(cashTransactions).where(eq(cashTransactions.refId, charge.id));
    expect(rows).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("kasir membatalkan (void) pembayaran dari gateway", () => {
  it("baris kas biaya admin & provider dibalik, charge pindah ke Tinjauan (payment_voided), refund tetap manual", async () => {
    await putGateway({ adminFee: 2500, recordProviderFee: true, providerFee: { qris: { fixed: 0, percentBps: 70 }, va: { fixed: 4000, percentBps: 0 } } });
    try {
      const s = await makeSubscription();
      const charge = await newCharge(s.subscriptionId);
      await simWebhook(charge);
      const paid = await loadCharge(charge.id);
      expect(paid.status).toBe("paid");
      const before = await db.select().from(cashTransactions).where(eq(cashTransactions.refId, charge.id));
      expect(before).toHaveLength(2);

      // RBAC: kasir tidak boleh membatalkan; admin boleh
      expect((await kasir(`/api/payments/${paid.paymentId}/void`, { method: "POST", body: { reason: "Salah nominal uji" } })).status).toBe(403);
      const voided = await admin(`/api/payments/${paid.paymentId}/void`, { method: "POST", body: { reason: "Salah nominal uji" } });
      expect(voided.status, await voided.clone().text()).toBe(200);

      // Dua baris pembalik (arah berlawanan, nominal sama, terkait baris asli); saldo bersih kembali nol
      const rows = await db.select().from(cashTransactions).where(eq(cashTransactions.refId, charge.id));
      expect(rows).toHaveLength(4);
      for (const original of before) {
        const reversal = rows.find((r) => r.reversalOfId === original.id);
        expect(reversal, `pembalik untuk ${original.description}`).toBeDefined();
        expect(reversal).toMatchObject({ direction: original.direction === "in" ? "out" : "in", amount: original.amount, accountId: original.accountId, categoryId: original.categoryId, refType: "gateway_charge" });
      }
      const net = rows.reduce((sum, r) => sum + (r.direction === "in" ? r.amount : -r.amount), 0);
      expect(net).toBe(0);

      // Charge menunggu tinjauan staf dengan alasan yang jelas, tidak bisa diposting ulang
      const after = await loadCharge(charge.id);
      expect(after).toMatchObject({ status: "review", reviewReason: "payment_voided", paymentId: paid.paymentId, resolvedAt: null });
      expect(after.failureReason).toContain("dibatalkan kasir");
      expect((await admin(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" })).status).toBe(409);
      const review = await j(admin("/api/payment-gateway/review"));
      expect(JSON.stringify(review)).toContain(charge.externalId);

      // Webhook susulan untuk charge ini tidak memposting lagi
      const replay = await simWebhook(charge);
      expect(replay.status).toBe(200);
      expect((await paymentsOf(s.subscriptionId)).filter((p) => !p.voidedAt)).toHaveLength(0);
      expect(await loadCharge(charge.id)).toMatchObject({ status: "review", reviewReason: "payment_voided" });

      // Audit: pembalikan kas dan pergantian status charge tercatat
      const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, charge.id), eq(auditLogs.action, "gateway.charge_review")));
      expect(audits.some((a) => (a.after as { reason?: string }).reason === "payment_voided")).toBe(true);

      // Staf menutup tagihan dengan catatan pengembalian dana manual
      const closed = await admin(`/api/payment-gateway/charges/${charge.id}/dismiss`, { method: "POST", body: { note: "Dana dikembalikan manual lewat dashboard provider" } });
      expect(closed.status).toBe(200);
      expect(await loadCharge(charge.id)).toMatchObject({ status: "failed" });
    } finally {
      await putGateway();
    }
  });

  it("tanpa biaya admin/provider: tidak ada baris kas gateway, charge tetap pindah ke Tinjauan; void ganda ditolak", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await simWebhook(charge);
    const paid = await loadCharge(charge.id);
    const voided = await admin(`/api/payments/${paid.paymentId}/void`, { method: "POST", body: { reason: "Pelanggan salah bayar" } });
    expect(voided.status).toBe(200);
    expect(await db.select().from(cashTransactions).where(eq(cashTransactions.refId, charge.id))).toHaveLength(0);
    expect(await loadCharge(charge.id)).toMatchObject({ status: "review", reviewReason: "payment_voided" });
    expect((await admin(`/api/payments/${paid.paymentId}/void`, { method: "POST", body: { reason: "sekali lagi" } })).status).toBe(409);
  });

  it("pembayaran kasir biasa (bukan gateway) tidak menyentuh charge mana pun", async () => {
    const s = await makeSubscription();
    const { payment } = await db.transaction((tx) =>
      recordPayment(tx, { subscriptionId: s.subscriptionId, method: "cash", cashAccountId: cashAccount, source: "cashier", idempotencyKey: randomUUID(), actor: { userId: null, label: "Uji kasir", staffId: null } }),
    );
    expect(payment.source).toBe("cashier");
    const voided = await admin(`/api/payments/${payment.id}/void`, { method: "POST", body: { reason: "Uji batal kasir" } });
    expect(voided.status).toBe(200);
    expect(await db.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.paymentId, payment.id))).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("kunci API: write-only dan terenkripsi", () => {
  it("hanya owner/super admin; bentuk kunci diperiksa terhadap lingkungan", async () => {
    const body = { provider: "midtrans", environment: "sandbox", apiKey: MID_KEY };
    expect((await admin("/api/payment-gateway/credentials", { method: "PUT", body })).status).toBe(403);
    expect((await kasir("/api/payment-gateway/credentials", { method: "PUT", body })).status).toBe(403);
    const prodInSandbox = await owner("/api/payment-gateway/credentials", { method: "PUT", body: { ...body, apiKey: "Mid-server-TESTKEY0000000001" } });
    expect(prodInSandbox.status).toBe(400);
    expect(JSON.stringify(await j(prodInSandbox))).not.toContain("Mid-server-TESTKEY");
    expect((await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "midtrans", environment: "sandbox" } })).status).toBe(400);
    expect((await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "simulator", environment: "sandbox", apiKey: MID_KEY } })).status).toBe(400);
    expect((await owner("/api/payment-gateway/credentials", { method: "PUT", body: { ...body, webhookSecret: "abcdefgh1234" } })).status).toBe(400);
  });

  it("kunci tersimpan terenkripsi, tidak pernah dikembalikan atau dicatat di audit; hapus kunci berfungsi", async () => {
    const saved = await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "midtrans", environment: "sandbox", apiKey: MID_KEY } });
    expect(saved.status).toBe(200);
    const savedText = await saved.text();
    expect(savedText).not.toContain(MID_KEY);
    expect(JSON.parse(savedText).credentials["midtrans:sandbox"]).toMatchObject({ hasApiKey: true, hasWebhookSecret: false });

    const config = await admin("/api/payment-gateway/config");
    const configText = await config.text();
    expect(configText).not.toContain(MID_KEY);
    expect(configText).not.toMatch(/Enc|apiKey"/);
    expect(JSON.parse(configText).credentials["midtrans:sandbox"].hasApiKey).toBe(true);
    const allSettings = JSON.stringify(await j(owner("/api/settings")));
    expect(allSettings).not.toContain(MID_KEY);

    const [row] = await db.select().from(paymentGatewayCredentials).where(and(eq(paymentGatewayCredentials.provider, "midtrans"), eq(paymentGatewayCredentials.environment, "sandbox")));
    expect(row!.apiKeyEnc).toMatch(/^v1:/);
    expect(row!.apiKeyEnc).not.toContain(MID_KEY);
    expect(createSecretBox(env.OMVI_ENCRYPTION_KEY).decrypt(row!.apiKeyEnc!)).toBe(MID_KEY);

    const audits = await db.select().from(auditLogs).where(inArray(auditLogs.action, ["gateway.credentials_set", "gateway.credentials_clear"]));
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain(MID_KEY);

    const cleared = await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "midtrans", environment: "sandbox", clear: true } });
    expect(cleared.status).toBe(200);
    expect((await j(cleared)).credentials["midtrans:sandbox"]).toMatchObject({ hasApiKey: false });
  });

  it("provider sungguhan tanpa kunci: tidak aktif dan checkout ditolak tanpa memanggil jaringan", async () => {
    const spy = vi.fn<FetchLike>(async () => new Response("{}"));
    setGatewayFetch(spy);
    await putGateway({ provider: "midtrans" });
    try {
      expect(await getGatewaySettingsPublic()).toMatchObject({ enabled: false });
      const s = await makeSubscription();
      expect((await checkout(kasir, s.subscriptionId)).res.status).toBe(409);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      await putGateway();
    }
  });
});

// ---------------------------------------------------------------------------
describe("Midtrans dengan fetch palsu", () => {
  /** Fetch palsu yang hanya mengenal host Midtrans dan merekam permintaan. */
  function midtransFetch(handlers: { charge?: (body: Record<string, unknown>) => Record<string, unknown>; status?: Record<string, unknown>; failCharge?: boolean }) {
    const calls: { url: string; method: string; auth: string | undefined; body: Record<string, unknown> | null }[] = [];
    const impl: FetchLike = async (url, init) => {
      if (!url.startsWith(MIDTRANS_BASE_URL.sandbox)) throw new Error(`Permintaan ke host tak dikenal diblokir: ${url}`);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url, method: init?.method ?? "GET", auth: (init?.headers as Record<string, string>)?.authorization, body });
      if (url.endsWith("/v2/charge")) {
        if (handlers.failCharge) return new Response(JSON.stringify({ status_message: `kunci ${MID_KEY} ditolak` }), { status: 401 });
        const type = (body!.payment_type as string) ?? "";
        const base = { status_code: "201", transaction_id: `mid-${randomUUID()}`, order_id: (body!.transaction_details as { order_id: string }).order_id };
        const extra = handlers.charge?.(body!) ?? (type === "qris" ? { qr_string: "00020101021226...MIDQR" } : type === "echannel" ? { bill_key: "990000000001", biller_code: "70012" } : { va_numbers: [{ bank: "bca", va_number: "81234000001" }] });
        return new Response(JSON.stringify({ ...base, ...extra }), { status: 200 });
      }
      return new Response(JSON.stringify(handlers.status ?? { status_code: "200", transaction_status: "pending" }), { status: 200 });
    };
    return { impl, calls };
  }

  const midWebhook = (orderId: string, grossAmount: string, status = "settlement", over: Record<string, unknown> = {}, key = MID_KEY) => {
    const statusCode = status === "settlement" ? "200" : status === "expire" ? "407" : "201";
    const body = { order_id: orderId, status_code: statusCode, gross_amount: grossAmount, transaction_id: `tx-${orderId}`, transaction_status: status, fraud_status: "accept", settlement_time: "2026-12-15 12:05:00", ...over };
    const signature_key = sha512(`${orderId}${statusCode}${grossAmount}${key}`);
    return app.request("/api/webhooks/payments/midtrans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, signature_key }) });
  };

  it("checkout QRIS, VA BCA dan VA Mandiri memanggil API Midtrans sandbox dengan kunci terenkripsi", async () => {
    await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "midtrans", environment: "sandbox", apiKey: MID_KEY } });
    await putGateway({ provider: "midtrans" });
    try {
      const f = midtransFetch({});
      setGatewayFetch(f.impl);
      expect(await getGatewaySettingsPublic()).toMatchObject({ enabled: true });
      const s = await makeSubscription();
      const q = await checkout(kasir, s.subscriptionId);
      expect(q.res.status).toBe(201);
      expect(q.body.checkout).toMatchObject({ provider: "midtrans", channel: "qris", qrString: "00020101021226...MIDQR" });
      const va = await checkout(kasir, s.subscriptionId, { channel: "va", bankCode: "BCA" });
      expect(va.body.checkout).toMatchObject({ vaNumber: "81234000001", bankCode: "BCA" });
      const mandiri = await checkout(kasir, s.subscriptionId, { channel: "va", bankCode: "MANDIRI" });
      expect(mandiri.body.checkout.vaNumber).toBe("990000000001");
      expect((await loadCharge(mandiri.body.checkout.checkoutId)).billerCode).toBe("70012");

      expect(f.calls).toHaveLength(3);
      expect(f.calls.map((c) => c.body!.payment_type)).toEqual(["qris", "bank_transfer", "echannel"]);
      expect(f.calls[0]!.auth).toBe(`Basic ${Buffer.from(`${MID_KEY}:`).toString("base64")}`);
      // Respons ke klien tidak memuat kunci
      expect(JSON.stringify([q.body, va.body, mandiri.body])).not.toContain(MID_KEY);
      const row = await loadCharge(q.body.checkout.checkoutId);
      expect(row.providerRef).toMatch(/^mid-/);
    } finally {
      await putGateway();
    }
  });

  it("galat provider -> 502 tanpa kunci, charge ditandai gagal", async () => {
    await putGateway({ provider: "midtrans" });
    try {
      setGatewayFetch(midtransFetch({ failCharge: true }).impl);
      const s = await makeSubscription();
      const { res, body } = await checkout(kasir, s.subscriptionId);
      expect(res.status).toBe(502);
      expect(JSON.stringify(body)).not.toContain(MID_KEY);
      const rows = await db.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.subscriptionId, s.subscriptionId));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe("failed");
      expect(rows[0]!.failureReason).not.toContain(MID_KEY);
      // Charge gagal tidak menghalangi percobaan berikutnya
      setGatewayFetch(midtransFetch({}).impl);
      expect((await checkout(kasir, s.subscriptionId)).res.status).toBe(201);
    } finally {
      await putGateway();
    }
  });

  it("webhook signature_key SHA-512: valid diposting sekali, salah ditolak, replay duplikat", async () => {
    await putGateway({ provider: "midtrans" });
    try {
      setGatewayFetch(midtransFetch({}).impl);
      const s = await makeSubscription();
      const q = await checkout(kasir, s.subscriptionId);
      const charge = await loadCharge(q.body.checkout.checkoutId);
      const gross = `${charge.amount}.00`;

      const bad = await midWebhook(charge.externalId, gross, "settlement", {}, "SB-Mid-server-SALAH000000000000");
      expect(bad.status).toBe(401);
      const tamper = await app.request("/api/webhooks/payments/midtrans", {
        method: "POST",
        body: JSON.stringify({ order_id: charge.externalId, status_code: "200", gross_amount: "1.00", transaction_id: "x", transaction_status: "settlement", signature_key: sha512(`${charge.externalId}200${gross}${MID_KEY}`) }),
      });
      expect(tamper.status).toBe(401);
      expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);

      const ok = await midWebhook(charge.externalId, gross);
      expect(await j(ok)).toMatchObject({ result: "paid" });
      expect(await j(midWebhook(charge.externalId, gross))).toMatchObject({ result: "duplicate" });
      expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);
      expect((await paymentsOf(s.subscriptionId))[0]!.idempotencyKey).toBe(`gateway:midtrans:${charge.externalId}`);
    } finally {
      await putGateway();
    }
  });

  it("webhook expire menandai kedaluwarsa; nominal salah -> tinjauan", async () => {
    await putGateway({ provider: "midtrans" });
    try {
      setGatewayFetch(midtransFetch({}).impl);
      const s = await makeSubscription();
      const a = await loadCharge((await checkout(kasir, s.subscriptionId)).body.checkout.checkoutId);
      expect(await j(midWebhook(a.externalId, `${a.amount}.00`, "expire"))).toMatchObject({ result: "expired" });
      const b = await loadCharge((await checkout(kasir, s.subscriptionId, { periods: 2 })).body.checkout.checkoutId);
      expect(await j(midWebhook(b.externalId, "50000.00"))).toMatchObject({ result: "review" });
      expect(await loadCharge(b.id)).toMatchObject({ status: "review", reviewReason: "amount_mismatch" });
    } finally {
      await putGateway();
    }
  });

  it("polling: tanpa kunci tidak ada panggilan jaringan; dengan kunci laporan lunas masuk tinjauan lalu diverifikasi ulang staf", async () => {
    await putGateway({ provider: "midtrans" });
    try {
      setGatewayFetch(midtransFetch({}).impl);
      const s = await makeSubscription();
      const charge = await loadCharge((await checkout(kasir, s.subscriptionId)).body.checkout.checkoutId);
      await db.update(paymentGatewayCharges).set({ createdAt: new Date(Date.now() - 60 * 60_000) }).where(eq(paymentGatewayCharges.id, charge.id));
      const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

      // 1) Tanpa kunci terenkripsi (box null) -> dilewati, fetch tidak dipanggil
      const spy = vi.fn<FetchLike>(async () => new Response("{}"));
      expect(await pollPendingCharges(db, { box: null, fetchImpl: spy })).toMatchObject({ skipped: true, checked: 0 });
      // 2) Kunci dihapus -> charge tidak dicek
      await db.delete(paymentGatewayCredentials).where(and(eq(paymentGatewayCredentials.provider, "midtrans"), eq(paymentGatewayCredentials.environment, "sandbox")));
      expect((await pollPendingCharges(db, { box, fetchImpl: spy })).checked).toBe(0);
      expect(spy).not.toHaveBeenCalled();

      // 3) Kunci ada -> status "settlement" dengan nominal benar masuk antrean tinjauan (belum diposting)
      await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "midtrans", environment: "sandbox", apiKey: MID_KEY } });
      const statusFetch = midtransFetch({ status: { status_code: "200", transaction_status: "settlement", gross_amount: `${charge.amount}.00`, transaction_id: "mid-poll", settlement_time: "2026-12-15 12:05:00" } });
      const out = await pollPendingCharges(db, { box, fetchImpl: statusFetch.impl });
      expect(out).toMatchObject({ checked: 1, foundPaid: 1 });
      expect(statusFetch.calls[0]!.url).toBe(`${MIDTRANS_BASE_URL.sandbox}/v2/${charge.externalId}/status`);
      expect(await loadCharge(charge.id)).toMatchObject({ status: "review", reviewReason: "poll_paid" });
      expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);

      // 4) Staf: provider tidak (lagi) melaporkan lunas -> 409; lunas -> diposting
      setGatewayFetch(midtransFetch({ status: { status_code: "200", transaction_status: "pending" } }).impl);
      expect((await admin(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" })).status).toBe(409);
      setGatewayFetch(midtransFetch({ status: { status_code: "200", transaction_status: "settlement", gross_amount: `${charge.amount}.00`, settlement_time: "2026-12-15 12:05:00" } }).impl);
      const posted = await admin(`/api/payment-gateway/charges/${charge.id}/post`, { method: "POST" });
      expect(posted.status, await posted.clone().text()).toBe(200);
      expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);
      expect(await loadCharge(charge.id)).toMatchObject({ status: "paid" });
    } finally {
      await putGateway();
    }
  });
});

// ---------------------------------------------------------------------------
describe("Xendit dengan fetch palsu", () => {
  function xenditFetch() {
    const calls: { url: string; body: Record<string, unknown> | null; headers: Record<string, string> }[] = [];
    const impl: FetchLike = async (url, init) => {
      if (!url.startsWith(XENDIT_BASE_URL)) throw new Error(`Permintaan ke host tak dikenal diblokir: ${url}`);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.endsWith("/qr_codes")) return new Response(JSON.stringify({ id: `qr_${randomUUID()}`, reference_id: body!.reference_id, qr_string: "00020101021226...XENDITQR", expires_at: body!.expires_at }), { status: 201 });
      return new Response(JSON.stringify({ id: `va_${randomUUID()}`, external_id: body!.external_id, account_number: "8808123400001", bank_code: body!.bank_code }), { status: 200 });
    };
    return { impl, calls };
  }

  it("aktif hanya bila Secret Key DAN callback token tersimpan; checkout QRIS & VA; webhook memakai x-callback-token", async () => {
    await putGateway({ provider: "xendit" });
    try {
      await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "xendit", environment: "sandbox", apiKey: XND_KEY } });
      expect(await getGatewaySettingsPublic()).toMatchObject({ enabled: false });
      await owner("/api/payment-gateway/credentials", { method: "PUT", body: { provider: "xendit", environment: "sandbox", webhookSecret: XND_TOKEN } });
      expect(await getGatewaySettingsPublic()).toMatchObject({ enabled: true });

      const f = xenditFetch();
      setGatewayFetch(f.impl);
      const s = await makeSubscription();
      const qr = await checkout(kasir, s.subscriptionId, { periods: 1 });
      expect(qr.body.checkout).toMatchObject({ provider: "xendit", qrString: "00020101021226...XENDITQR" });
      const va = await checkout(kasir, s.subscriptionId, { channel: "va", bankCode: "BNI" });
      expect(va.body.checkout).toMatchObject({ vaNumber: "8808123400001", bankCode: "BNI" });
      expect(f.calls.map((c) => c.url)).toEqual([`${XENDIT_BASE_URL}/qr_codes`, `${XENDIT_BASE_URL}/callback_virtual_accounts`]);
      expect(JSON.stringify([qr.body, va.body])).not.toMatch(/xnd_development|callback-token/);

      const vaCharge = await loadCharge(va.body.checkout.checkoutId);
      const hook = (token: string | undefined, paymentId: string, amount: number) =>
        app.request("/api/webhooks/payments/xendit", {
          method: "POST",
          headers: { "content-type": "application/json", ...(token ? { [XENDIT_TOKEN_HEADER]: token } : {}) },
          body: JSON.stringify({ payment_id: paymentId, external_id: vaCharge.externalId, amount, bank_code: "BNI", callback_virtual_account_id: "va_1" }),
        });
      expect((await hook("token-salah", "p1", vaCharge.amount)).status).toBe(401);
      expect((await hook(undefined, "p1", vaCharge.amount)).status).toBe(401);
      expect(await j(hook(XND_TOKEN, "pay-1", vaCharge.amount))).toMatchObject({ result: "paid" });
      expect(await j(hook(XND_TOKEN, "pay-1", vaCharge.amount))).toMatchObject({ result: "duplicate" });
      expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);

      // Notifikasi pembuatan VA diterima lalu diabaikan
      const created = await app.request("/api/webhooks/payments/xendit", { method: "POST", headers: { [XENDIT_TOKEN_HEADER]: XND_TOKEN }, body: JSON.stringify({ id: "va_1", external_id: vaCharge.externalId, status: "ACTIVE" }) });
      expect(await j(created)).toMatchObject({ ok: true, result: "ignored" });
    } finally {
      await putGateway();
      await db.delete(paymentGatewayCredentials).where(eq(paymentGatewayCredentials.provider, "xendit"));
    }
  });
});

// ---------------------------------------------------------------------------
describe("simulasi, daftar, dan rekonsiliasi", () => {
  it("tombol simulasi (admin) membayar tagihan simulator lewat jalur webhook yang sama", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    expect((await kasir(`/api/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: {} })).status).toBe(403);
    const res = await admin(`/api/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: {} });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await j(res)).toMatchObject({ result: "paid", charge: { status: "paid" } });
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(1);
    const again = await admin(`/api/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: {} });
    expect((await j(again)).result).toBe("already_paid");
    expect((await admin(`/api/payment-gateway/charges/${randomUUID()}/simulate`, { method: "POST", body: {} })).status).toBe(404);
  });

  it("simulator ditolak di lingkungan production: pengaturan, checkout, dan tombol simulasi", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    // Pengaturan baru ditolak
    const put = await owner("/api/settings/payment_gateway", { method: "PUT", body: { provider: "simulator", environment: "production", cashAccountId: gwAccount } });
    expect(put.status).toBe(400);
    // Sisa pengaturan lama (simulator + production) tidak aktif untuk portal dan checkout
    const [row] = await db.select().from(settings).where(eq(settings.key, "payment_gateway"));
    await db.update(settings).set({ value: { ...(row!.value as object), environment: "production" } }).where(eq(settings.key, "payment_gateway"));
    try {
      expect((await getGatewaySettingsPublic()).enabled).toBe(false);
      const res = await checkout(kasir, s.subscriptionId);
      expect(res.res.status).toBe(409);
    } finally {
      await putGateway();
    }
    // Tagihan simulator yang berasal dari production tidak bisa disimulasikan
    await db.update(paymentGatewayCharges).set({ environment: "production" }).where(eq(paymentGatewayCharges.id, charge.id));
    const sim = await admin(`/api/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: {} });
    expect(sim.status).toBe(409);
    expect(await paymentsOf(s.subscriptionId)).toHaveLength(0);
  });

  it("simulasi nominal salah masuk tinjauan", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    const res = await admin(`/api/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: { amount: 1 } });
    expect((await j(res)).result).toBe("review");
    expect((await loadCharge(charge.id)).reviewReason).toBe("amount_mismatch");
  });

  it("daftar tagihan: filter status/cara bayar/cari, total per status, detail tanpa kolom rahasia", async () => {
    const s = await makeSubscription();
    const a = await newCharge(s.subscriptionId);
    const b = await newCharge(s.subscriptionId, { channel: "va", bankCode: "BRI" });
    await simWebhook(a);
    const paid = await j(kasir(`/api/payment-gateway/charges?status=paid&q=${s.code}`));
    expect(paid.items.map((c: { id: string }) => c.id)).toEqual([a.id]);
    expect(paid.items[0]).toMatchObject({ customerCode: s.code, paymentCode: expect.any(String), channel: "qris" });
    const va = await j(kasir(`/api/payment-gateway/charges?channel=va&q=${s.code}`));
    expect(va.items.map((c: { id: string }) => c.id)).toEqual([b.id]);
    expect(va.byStatus.length).toBeGreaterThan(0);
    const detail = await j(kasir(`/api/payment-gateway/charges/${b.id}`));
    expect(detail.vaNumber).toBeTruthy();
    expect(JSON.stringify(detail)).not.toMatch(/Enc"|apiKey|webhookSecret/);
    expect((await kasir("/api/payment-gateway/charges?status=aneh")).status).toBe(400);
    expect((await kasir("/api/payment-gateway/charges?from=2026-12-31&to=2026-01-01")).status).toBe(400);
    expect((await kasir(`/api/payment-gateway/charges/${randomUUID()}`)).status).toBe(404);
    const summary = await j(kasir("/api/payment-gateway/summary"));
    expect(summary).toMatchObject({ review: expect.any(Number), unknownEvents: expect.any(Number), pending: expect.any(Number) });
  });

  it("rekonsiliasi manual: temuan untuk pembayaran gateway tanpa charge; hasil bersih untuk alur normal", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await simWebhook(charge);
    // Pembayaran bersumber gateway tanpa charge (mis. dicatat lewat jalur lain)
    const orphan = await makeSubscription();
    const orphanPayment = await db.transaction((tx) =>
      recordPayment(tx, { subscriptionId: orphan.subscriptionId, method: "gateway", cashAccountId: gwAccount, source: "gateway", idempotencyKey: `gateway:simulator:OMVI-YATIM-${randomUUID().slice(0, 8)}`, actor: { userId: null, label: "Uji yatim", staffId: null } }),
    );
    expect((await kasir("/api/payment-gateway/reconciliations/run", { method: "POST", body: {} })).status).toBe(403);
    const date = todayLocal();
    // Hapus run terjadwal/manual lama hari ini supaya hitungan pasti
    await db.delete(paymentGatewayReconciliations).where(eq(paymentGatewayReconciliations.businessDate, date));
    const run = await admin("/api/payment-gateway/reconciliations/run", { method: "POST", body: { businessDate: date } });
    expect(run.status, await run.clone().text()).toBe(201);
    const row = await j(run);
    expect(row).toMatchObject({ status: "success", trigger: "manual", businessDate: date });
    const detail = await j(admin(`/api/payment-gateway/reconciliations/${row.id}`));
    const issues = detail.findings.map((f: { issue: string; paymentCode: string | null; externalId: string | null }) => `${f.issue}:${f.paymentCode ?? f.externalId}`);
    expect(issues).toContain(`payment_without_charge:${orphanPayment.payment.code}`);
    // Charge yang normal (lunas, kas cocok) tidak ada temuannya
    expect(detail.findings.filter((f: { externalId: string | null }) => f.externalId === charge.externalId)).toHaveLength(0);
    expect(detail.summary.paid).toBeGreaterThanOrEqual(1);

    const list = await j(admin("/api/payment-gateway/reconciliations"));
    expect(list.items[0]).toHaveProperty("findingCount");
    expect(list.items[0]).not.toHaveProperty("findings");
    expect((await admin("/api/payment-gateway/reconciliations/run", { method: "POST", body: { businessDate: addDays(today, 3) } })).status).toBe(400);
    expect((await admin(`/api/payment-gateway/reconciliations/${randomUUID()}`)).status).toBe(404);
  });

  it("rekonsiliasi terjadwal hanya satu per tanggal; temuan selisih kas terdeteksi", async () => {
    const { runReconciliation } = await import("@omvi/payment-gateway/jobs");
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    await simWebhook(charge);
    const paid = await loadCharge(charge.id);
    // Rusak kas dengan sengaja: hapus baris kas masuk pembayaran
    await db.delete(cashTransactions).where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, paid.paymentId!)));
    const date = addDays(today, -400);
    const first = await runReconciliation(db, { businessDate: date, trigger: "schedule" });
    expect(first.id).toBeTruthy();
    const second = await runReconciliation(db, { businessDate: date, trigger: "schedule" });
    expect(second.id).toBeNull();
    // Hari ini juga dijalankan (charge yang rusak dibuat hari ini)
    await db.delete(paymentGatewayReconciliations).where(eq(paymentGatewayReconciliations.businessDate, today));
    const out = await runReconciliation(db, { businessDate: today, trigger: "schedule" });
    const [run] = await db.select().from(paymentGatewayReconciliations).where(eq(paymentGatewayReconciliations.id, out.id!));
    expect(run!.findings.some((f) => f.issue === "payment_without_cash" && f.externalId === charge.externalId)).toBe(true);
    expect(run!.summary.issue_payment_without_cash).toBeGreaterThanOrEqual(1);
  });

  it("peringatan kasir tidak muncul lagi setelah tagihan dibayar", async () => {
    const s = await makeSubscription();
    const charge = await newCharge(s.subscriptionId);
    expect((await j(kasir(`/api/payment-gateway/pending?subscriptionId=${s.subscriptionId}`))).items).toHaveLength(1);
    await simWebhook(charge);
    expect((await j(kasir(`/api/payment-gateway/pending?subscriptionId=${s.subscriptionId}`))).items).toHaveLength(0);
  });

  it("jumlah baris tabel event & charge konsisten (tidak ada baris yatim)", async () => {
    const [row] = await db.execute<{ n: number }>(sql`select count(*)::int as n from payment_gateway_events e left join payment_gateway_charges c on c.id = e.charge_id where e.charge_id is not null and c.id is null`).then((r) => r.rows);
    expect(row!.n).toBe(0);
  });
});
