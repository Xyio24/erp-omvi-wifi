/**
 * Uji API kasir & pembayaran terhadap database uji `<db>_test`.
 * Data fiktif: "Pelanggan Contoh Kasir N", kode TSTK..., nomor 62812000xxxx, email @test.local.
 * Antrean aksi jaringan di-mock (tidak ada perangkat yang dihubungi); pesan WhatsApp hanya
 * masuk outbox (mode manual karena kirim otomatis mati), tidak ada yang terkirim.
 */
import { randomUUID } from "node:crypto";
import { addDays, todayLocal } from "@omvi/core";
import { and, asc, eq, inArray, sql } from "@omvi/db";
import {
  auditLogs,
  cashAccounts,
  cashCategories,
  cashTransactions,
  customers,
  messageOutbox,
  packages,
  payments,
  staff,
  staffRoles,
  subscriptions,
} from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { recordPayment } from "../src/services/payments";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import type { NetworkActionRequest } from "../src/services/network-actions";
import type { StaffRole } from "../src/types";

// Stub aksi jaringan diganti mock supaya panggilan setelah commit bisa diperiksa.
const net = vi.hoisted(() => ({ calls: [] as NetworkActionRequest[] }));
vi.mock("../src/services/network-actions", () => ({
  enqueueNetworkAction: async (req: NetworkActionRequest) => {
    net.calls.push(req);
  },
}));

const ORIGIN = webOrigins[0]!;
interface RequestInit2 {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}
type Client = (path: string, init?: RequestInit2) => Promise<Response>;
// Respons JSON di tes cukup bertipe any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

async function makeUser(email: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Kasir Uji ${roles.join("+")}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password, staffId: row!.id };
}

async function login(roles: StaffRole[], suffix = ""): Promise<{ client: Client; staffId: string }> {
  const { email, password, staffId } = await makeUser(`bayar-${roles.join("-")}${suffix}@test.local`, roles);
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const client: Client = async (path, init = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json", ...init.headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  return { client, staffId };
}

let owner: Client;
let admin: Client;
let kasir: Client;
let kasir2: Client;
/** Kasir khusus tes riwayat & rekap (tidak dipakai tes lain supaya hitungannya pasti). */
let kasir3: Client;
let teknisi: Client;
let sales: Client;
let noc: Client;
let kasirStaffId: string;
let kasir2StaffId: string;
let kasir3StaffId: string;

let pkg15: { id: string; price: number };
let kasTunai: string;
let rekening: string;
let originalCompany: unknown;

const today = todayLocal();

/** Buat pelanggan + layanan langsung di DB. */
let seq = 0;
async function makeSubscription(opts: {
  status?: "active" | "isolated" | "suspended" | "terminated" | "pending_install";
  nextDueDate?: string | null;
  isolatedSince?: string | null;
  isFasum?: boolean;
  phone?: string | null;
}) {
  seq += 1;
  const code = `TSTK${String(seq).padStart(3, "0")}`;
  const [customer] = await db
    .insert(customers)
    .values({
      code,
      name: `Pelanggan Contoh Kasir ${seq}`,
      phone: opts.phone === undefined ? `62812000${String(3000 + seq)}` : opts.phone,
      address: `Jl. Contoh Kasir No. ${seq}`,
    })
    .returning();
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg15.id,
      status: opts.status ?? "active",
      isFasum: opts.isFasum ?? false,
      pppoeUsername: code,
      psbDate: addDays(today, -120),
      activatedAt: new Date(),
      nextDueDate: opts.nextDueDate === undefined ? addDays(today, 5) : opts.nextDueDate,
      isolatedSince: opts.isolatedSince ?? null,
    })
    .returning();
  return { customerId: customer!.id, subscriptionId: sub!.id, code, phone: customer!.phone };
}

function pay(client: Client, body: Record<string, unknown>, key: string = randomUUID()) {
  return client("/api/payments", { method: "POST", body, headers: { "idempotency-key": key } });
}

async function loadSub(id: string) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
  return row!;
}

beforeAll(async () => {
  const o = await login(["owner"]);
  const a = await login(["admin"]);
  const k = await login(["kasir"]);
  const k2 = await login(["kasir"], "-2");
  owner = o.client;
  admin = a.client;
  kasir = k.client;
  kasir2 = k2.client;
  kasirStaffId = k.staffId;
  kasir2StaffId = k2.staffId;
  const k3 = await login(["kasir"], "-3");
  kasir3 = k3.client;
  kasir3StaffId = k3.staffId;
  teknisi = (await login(["teknisi"])).client;
  sales = (await login(["sales"])).client;
  noc = (await login(["noc"])).client;

  const [p] = await db.select({ id: packages.id, price: packages.price }).from(packages).where(eq(packages.name, "15 Mbps"));
  pkg15 = p!;
  // Berkas tes lain menambah akun kas ke database bersama: pilih akun tunai dengan aturan yang sama seperti API
  // (aktif, tertua dulu), jangan sekadar "yang pertama ditemukan".
  const accounts = await db.select().from(cashAccounts).where(eq(cashAccounts.active, true)).orderBy(asc(cashAccounts.createdAt), asc(cashAccounts.name));
  kasTunai = accounts.find((x) => x.type === "cash")!.id;
  rekening = accounts.find((x) => x.type === "bank")!.id;

  // {{info_rekening}} wajib terisi untuk template KONFIRMASI_BAYAR; dikembalikan di afterAll.
  originalCompany = (await j(owner("/api/settings"))).company;
  const res = await owner("/api/settings/company", {
    method: "PUT",
    body: { name: "OMVI Uji Kasir", bankInfo: "BANK UJI 0000-0000 a.n. Pemilik Contoh", phone: "081200000000" },
  });
  expect(res.status).toBe(200);
});

afterAll(async () => {
  if (originalCompany) await owner("/api/settings/company", { method: "PUT", body: originalCompany });
  await pool.end();
});

// ---------------------------------------------------------------------------
describe("kasir: hak akses & validasi", () => {
  it("teknisi, sales & NOC tidak punya akses ke modul kasir", async () => {
    const id = randomUUID();
    for (const client of [teknisi, sales, noc]) {
      expect((await client("/api/cashier/lookup?q=TSTK")).status).toBe(403);
      expect((await client(`/api/cashier/customers/${id}`)).status).toBe(403);
      expect((await client("/api/cashier/cash-accounts")).status).toBe(403);
      expect((await client("/api/payments/preview", { method: "POST", body: { subscriptionId: id } })).status).toBe(403);
      expect((await pay(client, { subscriptionId: id, method: "cash" })).status).toBe(403);
      expect((await client("/api/payments")).status).toBe(403);
      expect((await client("/api/payments/recap")).status).toBe(403);
      expect((await client(`/api/payments/${id}`)).status).toBe(403);
      expect((await client(`/api/payments/${id}/void`, { method: "POST", body: { reason: "Salah input" } })).status).toBe(403);
    }
  });

  it("kasir tidak boleh membatalkan pembayaran atau mengubah nominal", async () => {
    const s = await makeSubscription({});
    expect((await kasir(`/api/payments/${randomUUID()}/void`, { method: "POST", body: { reason: "Salah input" } })).status).toBe(403);
    const res = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash", amount: 100_000, amountReason: "Diskon" });
    expect(res.status).toBe(403);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 5));
  });

  it("Idempotency-Key wajib", async () => {
    const s = await makeSubscription({});
    const missing = await kasir("/api/payments", { method: "POST", body: { subscriptionId: s.subscriptionId, method: "cash" } });
    expect(missing.status).toBe(400);
    expect((await j(missing)).issues[0].path).toBe("idempotency-key");
    const tooShort = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }, "abc");
    expect(tooShort.status).toBe(400);
  });

  it("validasi input pembayaran", async () => {
    const s = await makeSubscription({});
    const issues = async (body: Record<string, unknown>) => {
      const res = await pay(admin, { subscriptionId: s.subscriptionId, ...body });
      expect(res.status).toBe(400);
      return ((await j(res)).issues as { path: string }[]).map((i) => i.path);
    };
    expect(await issues({ method: "cash", periods: 0 })).toContain("periods");
    expect(await issues({ method: "cash", periods: 13 })).toContain("periods");
    expect(await issues({ method: "cash", periods: 1.5 })).toContain("periods");
    expect(await issues({ method: "bitcoin" })).toContain("method");
    expect(await issues({ method: "transfer" })).toEqual(expect.arrayContaining(["cashAccountId", "proofDate"]));
    expect(await issues({ method: "cash", amount: 100_000 })).toContain("amountReason");
    expect(await issues({ method: "cash", amount: 0, amountReason: "x" })).toContain("amount");
    expect((await pay(kasir, { subscriptionId: "bukan-uuid", method: "cash" })).status).toBe(400);
    expect((await kasir("/api/cashier/lookup?q=a")).status).toBe(400);
    expect((await kasir("/api/payments/bukan-uuid")).status).toBe(400);
    expect((await kasir("/api/payments?from=2026-12-10&to=2026-12-01")).status).toBe(400);
    expect((await pay(kasir, { subscriptionId: randomUUID(), method: "cash" })).status).toBe(404);
    // Tidak ada yang berubah
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 5));
  });
});

// ---------------------------------------------------------------------------
describe("kasir: cari pelanggan & pratinjau", () => {
  let active: Awaited<ReturnType<typeof makeSubscription>>;
  let isolated: Awaited<ReturnType<typeof makeSubscription>>;
  let fasum: Awaited<ReturnType<typeof makeSubscription>>;

  beforeAll(async () => {
    active = await makeSubscription({ nextDueDate: addDays(today, 7) });
    isolated = await makeSubscription({ status: "isolated", nextDueDate: addDays(today, -10), isolatedSince: addDays(today, -9) });
    fasum = await makeSubscription({ isFasum: true, nextDueDate: null });
  });

  it("cari berdasarkan ID, nama & nomor HP; layanan berisi harga, status & keterlambatan", async () => {
    const byCode = await j(kasir(`/api/cashier/lookup?q=${isolated.code}`));
    expect(byCode.items[0]).toMatchObject({ id: isolated.customerId, code: isolated.code });
    expect(byCode.items[0].subscriptions).toHaveLength(1);
    expect(byCode.items[0].subscriptions[0]).toMatchObject({
      id: isolated.subscriptionId,
      status: "isolated",
      isolated: true,
      dueState: "overdue",
      daysOverdue: 10,
      nextDueDate: addDays(today, -10),
      payable: true,
      blockedReason: null,
      package: { id: pkg15.id, price: 120_000, name: "15 Mbps" },
    });

    const local = `0${active.phone!.slice(2)}`;
    const byPhone = await j(kasir(`/api/cashier/lookup?q=${local}`));
    expect(byPhone.items.map((i: { id: string }) => i.id)).toContain(active.customerId);

    const byName = await j(admin(`/api/cashier/lookup?q=${encodeURIComponent("Contoh Kasir")}`));
    expect(byName.items.length).toBeGreaterThanOrEqual(3);

    const f = await j(kasir(`/api/cashier/customers/${fasum.customerId}`));
    expect(f.subscriptions[0]).toMatchObject({ payable: false, dueState: "fasum" });
    expect(f.subscriptions[0].blockedReason).toMatch(/fasum/i);
    expect((await kasir(`/api/cashier/customers/${randomUUID()}`)).status).toBe(404);
  });

  it("akun kas aktif untuk pilihan metode", async () => {
    const list = await j(kasir("/api/cashier/cash-accounts"));
    expect(list.map((a: { id: string }) => a.id)).toEqual(expect.arrayContaining([kasTunai, rekening]));
  });

  it("pratinjau aktif: bergulir dari jatuh tempo lama, beberapa periode", async () => {
    const p = await j(kasir("/api/payments/preview", { method: "POST", body: { subscriptionId: active.subscriptionId, periods: 2 } }));
    expect(p).toMatchObject({
      periods: 2,
      unitPrice: 120_000,
      amount: 240_000,
      previousDueDate: addDays(today, 7),
      periodStart: addDays(today, 7),
      periodEnd: addDays(today, 67),
      wasIsolated: false,
      paymentDate: today,
      cycleDays: 30,
    });
  });

  it("pratinjau isolir: dihitung dari hari ini", async () => {
    const p = await j(kasir("/api/payments/preview", { method: "POST", body: { subscriptionId: isolated.subscriptionId } }));
    expect(p).toMatchObject({ periods: 1, amount: 120_000, periodStart: today, periodEnd: addDays(today, 30), wasIsolated: true });
  });

  it("pratinjau fasum ditolak", async () => {
    const res = await kasir("/api/payments/preview", { method: "POST", body: { subscriptionId: fasum.subscriptionId } });
    expect(res.status).toBe(400);
    expect((await j(res)).error).toMatch(/fasum/i);
  });
});

// ---------------------------------------------------------------------------
describe("kasir: catat pembayaran", () => {
  it("layanan aktif bayar tunai: jatuh tempo bergulir, buku kas, audit, pesan konfirmasi", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 3) });
    const res = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" });
    expect(res.status).toBe(201);
    const body = await j(res);
    const p = body.payment;
    expect(p.code).toMatch(/^KW-\d{4}-\d{4,}$/);
    expect(p.code.slice(3, 7)).toBe(`${today.slice(2, 4)}${today.slice(5, 7)}`);
    expect(p).toMatchObject({
      amount: 120_000,
      method: "cash",
      periods: 1,
      periodStart: addDays(today, 3),
      periodEnd: addDays(today, 33),
      previousDueDate: addDays(today, 3),
      source: "cashier",
      cashAccountId: kasTunai,
      cashierStaffId: kasirStaffId,
      customerCode: s.code,
      packageName: "15 Mbps",
      voidedAt: null,
      voidBlockedReason: null,
      company: { name: "OMVI Uji Kasir" },
    });
    expect(body).toMatchObject({ replayed: false, wasIsolated: false, networkAction: null });

    const sub = await loadSub(s.subscriptionId);
    expect(sub).toMatchObject({ status: "active", nextDueDate: addDays(today, 33) });

    const txs = await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, p.id)));
    expect(txs).toHaveLength(1);
    const [category] = await db.select().from(cashCategories).where(eq(cashCategories.id, txs[0]!.categoryId!));
    expect(category).toMatchObject({ name: "Pembayaran Pelanggan", system: true });
    expect(txs[0]).toMatchObject({ accountId: kasTunai, direction: "in", amount: 120_000, txDate: today, customerId: s.customerId });

    const logs = await db.select({ action: auditLogs.action }).from(auditLogs).where(
      inArray(auditLogs.entityId, [p.id, s.subscriptionId, txs[0]!.id]),
    );
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(["payment.create", "subscription.payment", "cash_transaction.create"]));

    // Kirim otomatis mati -> mode manual: teks + link wa.me untuk kasir
    expect(body.whatsapp).toMatchObject({ ok: true, mode: "manual", status: "manual_pending", created: true });
    expect(body.whatsapp.waMeLink).toMatch(new RegExp(`^https://wa\\.me/${s.phone}\\?text=`));
    expect(body.whatsapp.text).toContain("Rp 120.000");
    expect(body.whatsapp.text).toContain(s.code);
    expect(body.whatsapp.text).toContain("BANK UJI");
    const [msg] = await db.select().from(messageOutbox).where(eq(messageOutbox.dedupeKey, `payment:${p.id}:konfirmasi`));
    expect(msg).toMatchObject({ templateKey: "KONFIRMASI_BAYAR", refType: "payment", refId: p.id, channel: "manual" });
    const [msgLog] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, msg!.id), eq(auditLogs.action, "message.create")));
    expect(msgLog).toBeTruthy();
    expect(net.calls.filter((c) => c.subscriptionId === s.subscriptionId)).toHaveLength(0);
  });

  it("layanan isolir: jatuh tempo dari hari ini, status aktif, buka isolir diantrekan setelah commit", async () => {
    const s = await makeSubscription({ status: "isolated", nextDueDate: addDays(today, -20), isolatedSince: addDays(today, -19) });
    const res = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" });
    expect(res.status).toBe(201);
    const body = await j(res);
    expect(body).toMatchObject({ wasIsolated: true, networkAction: "restore" });
    expect(body.payment).toMatchObject({ periodStart: today, periodEnd: addDays(today, 30), restoredFromIsolation: true });
    expect(await loadSub(s.subscriptionId)).toMatchObject({ status: "active", isolatedSince: null, nextDueDate: addDays(today, 30) });
    expect(net.calls).toContainEqual({ action: "restore", subscriptionId: s.subscriptionId, reason: "payment", actorUserId: expect.any(String) });
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, s.subscriptionId), eq(auditLogs.action, "subscription.payment_restore")));
    expect(log?.before).toMatchObject({ status: "isolated", isolatedSince: addDays(today, -19) });
  });

  it("beberapa periode sekaligus", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 10) });
    const body = await j(pay(admin, { subscriptionId: s.subscriptionId, method: "cash", periods: 3 }));
    expect(body.payment).toMatchObject({ periods: 3, amount: 360_000, periodStart: addDays(today, 10), periodEnd: addDays(today, 100) });
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 100));
  });

  it("transfer: wajib rekening non-tunai & tanggal bukti; uang masuk ke rekening tersebut", async () => {
    const s = await makeSubscription({});
    const wrongAccount = await pay(kasir, { subscriptionId: s.subscriptionId, method: "transfer", cashAccountId: kasTunai, proofDate: today });
    expect(wrongAccount.status).toBe(400);
    const cashToBank = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash", cashAccountId: rekening });
    expect(cashToBank.status).toBe(400);
    const future = await pay(kasir, { subscriptionId: s.subscriptionId, method: "transfer", cashAccountId: rekening, proofDate: addDays(today, 1) });
    expect(future.status).toBe(400);

    const res = await pay(kasir, {
      subscriptionId: s.subscriptionId,
      method: "transfer",
      cashAccountId: rekening,
      proofDate: addDays(today, -1),
      notes: "Transfer sore",
    });
    expect(res.status).toBe(201);
    const p = (await j(res)).payment;
    expect(p).toMatchObject({ method: "transfer", cashAccountId: rekening, proofDate: addDays(today, -1), notes: "Transfer sore" });
    const [tx] = await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, p.id)));
    expect(tx).toMatchObject({ accountId: rekening, direction: "in", amount: 120_000 });
  });

  it("fasum, ditangguhkan, berhenti & menunggu pasang ditolak tanpa perubahan", async () => {
    for (const opts of [
      { isFasum: true, nextDueDate: null },
      { status: "suspended" as const },
      { status: "terminated" as const },
      { status: "pending_install" as const, nextDueDate: null },
    ]) {
      const s = await makeSubscription(opts);
      const res = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" });
      expect(res.status).toBe(400);
      const rows = await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId));
      expect(rows).toHaveLength(0);
    }
  });

  it("admin boleh mengisi nominal manual dengan alasan", async () => {
    const s = await makeSubscription({});
    const body = await j(pay(admin, { subscriptionId: s.subscriptionId, method: "cash", amount: 100_000, amountReason: "Diskon kompensasi gangguan" }));
    expect(body.payment).toMatchObject({ amount: 100_000, normalAmount: 120_000, amountOverrideReason: "Diskon kompensasi gangguan" });
    const [tx] = await db
      .select()
      .from(cashTransactions)
      .where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, body.payment.id)));
    expect(tx!.amount).toBe(100_000);
    expect(body.whatsapp.text).toContain("Rp 100.000");
  });

  it("pelanggan tanpa nomor WhatsApp: pembayaran tetap tersimpan, konfirmasi gagal dengan alasan", async () => {
    const s = await makeSubscription({ phone: null });
    const res = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" });
    expect(res.status).toBe(201);
    const body = await j(res);
    expect(body.whatsapp.ok).toBe(false);
    expect(body.whatsapp.error).toMatch(/nomor WhatsApp/);
    expect(body.payment.confirmation).toBeNull();

    const s2 = await makeSubscription({});
    const quiet = await j(pay(kasir, { subscriptionId: s2.subscriptionId, method: "cash", sendWhatsapp: false }));
    expect(quiet.whatsapp).toBeNull();
    // Bisa dibuat belakangan dari panel sukses / kuitansi; idempoten
    const first = await kasir(`/api/payments/${quiet.payment.id}/confirmation`, { method: "POST" });
    expect(first.status).toBe(200);
    const again = await j(kasir(`/api/payments/${quiet.payment.id}/confirmation`, { method: "POST" }));
    expect(again).toMatchObject({ ok: true, created: false, messageId: (await j(first)).messageId });
  });
});

// ---------------------------------------------------------------------------
describe("kasir: idempoten & bersamaan", () => {
  it("Idempotency-Key yang sama mengembalikan pembayaran pertama", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 4) });
    const key = randomUUID();
    const first = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }, key);
    expect(first.status).toBe(201);
    const a = await j(first);
    const second = await pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }, key);
    expect(second.status).toBe(200);
    const b = await j(second);
    expect(b.replayed).toBe(true);
    expect(b.payment.id).toBe(a.payment.id);
    expect(b.payment.code).toBe(a.payment.code);

    expect(await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId))).toHaveLength(1);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 34));
    const txs = await db.select().from(cashTransactions).where(eq(cashTransactions.refId, a.payment.id));
    expect(txs).toHaveLength(1);
    const msgs = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "payment"), eq(messageOutbox.refId, a.payment.id)));
    expect(msgs).toHaveLength(1);

    // Kunci yang sama untuk layanan lain ditolak
    const other = await makeSubscription({});
    expect((await pay(kasir, { subscriptionId: other.subscriptionId, method: "cash" }, key)).status).toBe(409);
    expect((await loadSub(other.subscriptionId)).nextDueDate).toBe(addDays(today, 5));
  });

  it("replay pembayaran yang membuka isolir mengantrekan ulang buka isolir (antrean hilang setelah commit)", async () => {
    const s = await makeSubscription({ status: "isolated", nextDueDate: addDays(today, -10), isolatedSince: addDays(today, -9) });
    const key = randomUUID();
    const first = await j(pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }, key));
    expect(first).toMatchObject({ replayed: false, networkAction: "restore" });
    const before = net.calls.filter((c) => c.subscriptionId === s.subscriptionId && c.action === "restore").length;
    expect(before).toBe(1);

    const again = await j(pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }, key));
    expect(again).toMatchObject({ replayed: true, wasIsolated: true, networkAction: "restore" });
    expect(net.calls.filter((c) => c.subscriptionId === s.subscriptionId && c.action === "restore")).toHaveLength(2);
    expect(await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId))).toHaveLength(1);

    // Replay pembayaran biasa (bukan buka isolir) tidak mengantrekan apa pun
    const plain = await makeSubscription({ nextDueDate: addDays(today, 3) });
    const k2 = randomUUID();
    await pay(kasir, { subscriptionId: plain.subscriptionId, method: "cash" }, k2);
    expect(await j(pay(kasir, { subscriptionId: plain.subscriptionId, method: "cash" }, k2))).toMatchObject({ replayed: true, networkAction: null });
    expect(net.calls.filter((c) => c.subscriptionId === plain.subscriptionId)).toHaveLength(0);
  });

  it("pembayaran terakhir mengikuti urutan pencatatan, bukan awal transaksi atau tanggal bayar", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 5) });
    const actor: Parameters<typeof recordPayment>[1]["actor"] = { userId: null, label: "Uji", staffId: null };
    // Dua pembayaran di satu transaksi (createdAt = now() akan sama); yang kedua diberi tanggal bayar lebih awal
    const ids = await db.transaction(async (tx) => {
      const a = await recordPayment(tx, { subscriptionId: s.subscriptionId, method: "cash", source: "cashier", actor, paidAt: new Date() });
      const b = await recordPayment(tx, {
        subscriptionId: s.subscriptionId,
        method: "cash",
        source: "cashier",
        actor,
        paidAt: new Date(Date.now() - 3_600_000),
      });
      return [a.payment.id, b.payment.id] as const;
    });
    const [first, second] = ids;
    const blocked = await admin(`/api/payments/${first}/void`, { method: "POST", body: { reason: "Uji urutan" } });
    expect(blocked.status).toBe(409);
    const ok = await admin(`/api/payments/${second}/void`, { method: "POST", body: { reason: "Uji urutan" } });
    expect(ok.status).toBe(200);
  });

  it("klik ganda bersamaan dengan kunci sama: hanya satu pembayaran", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 2) });
    const key = randomUUID();
    const results = await Promise.all([0, 1].map(() => pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }, key)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    const bodies = await Promise.all(results.map(j));
    expect(bodies[0].payment.id).toBe(bodies[1].payment.id);
    expect(await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId))).toHaveLength(1);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 32));
  });

  it("dua pembayaran bersamaan untuk layanan sama diterapkan berurutan dengan periode konsisten", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 6) });
    const results = await Promise.all([
      pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }),
      pay(kasir2, { subscriptionId: s.subscriptionId, method: "cash", periods: 2 }),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    const rows = await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId)).orderBy(asc(payments.createdAt));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.periodStart).toBe(addDays(today, 6));
    expect(rows[1]!.periodStart).toBe(rows[0]!.periodEnd);
    expect(rows[1]!.previousDueDate).toBe(rows[0]!.periodEnd);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 6 + 90));
    expect(new Set(rows.map((r) => r.code)).size).toBe(2);
  });
});

// ---------------------------------------------------------------------------
describe("kasir: pembatalan", () => {
  it("hanya pembayaran terakhir; jatuh tempo dikembalikan; transaksi kas pembalik, tanpa menghapus", async () => {
    const s = await makeSubscription({ nextDueDate: addDays(today, 8) });
    const p1 = (await j(pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }))).payment;
    const p2 = (await j(pay(kasir, { subscriptionId: s.subscriptionId, method: "transfer", cashAccountId: rekening, proofDate: today }))).payment;
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 68));

    const notLatest = await admin(`/api/payments/${p1.id}/void`, { method: "POST", body: { reason: "Salah input" } });
    expect(notLatest.status).toBe(409);
    expect((await j(notLatest)).error).toMatch(/terakhir/);
    expect((await j(kasir(`/api/payments/${p1.id}`))).voidBlockedReason).toMatch(/terakhir/);

    expect((await admin(`/api/payments/${p2.id}/void`, { method: "POST", body: {} })).status).toBe(400);
    expect((await admin(`/api/payments/${p2.id}/void`, { method: "POST", body: { reason: "  " } })).status).toBe(400);

    const res = await admin(`/api/payments/${p2.id}/void`, { method: "POST", body: { reason: "Transfer belum masuk" } });
    expect(res.status).toBe(200);
    const body = await j(res);
    expect(body.payment).toMatchObject({ id: p2.id, voidReason: "Transfer belum masuk", voidedByName: "Kasir Uji admin" });
    expect(body.payment.voidedAt).toBeTruthy();
    expect(body).toMatchObject({ reIsolated: false, networkAction: null });
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 38));

    const txs = await db.select().from(cashTransactions).where(eq(cashTransactions.refId, p2.id)).orderBy(asc(cashTransactions.createdAt));
    expect(txs.map((t) => [t.refType, t.direction, t.amount, t.accountId])).toEqual([
      ["payment", "in", 120_000, rekening],
      ["payment_void", "out", 120_000, rekening],
    ]);
    expect(await db.select().from(payments).where(eq(payments.id, p2.id))).toHaveLength(1);

    const again = await admin(`/api/payments/${p2.id}/void`, { method: "POST", body: { reason: "Ulang" } });
    expect(again.status).toBe(409);
    expect((await j(again)).error).toMatch(/sudah dibatalkan/);
    expect((await kasir(`/api/payments/${p2.id}/confirmation`, { method: "POST" })).status).toBe(400);

    // Sekarang p1 yang terakhir: boleh dibatalkan, jatuh tempo kembali ke awal
    expect((await owner(`/api/payments/${p1.id}/void`, { method: "POST", body: { reason: "Pelanggan salah" } })).status).toBe(200);
    expect((await loadSub(s.subscriptionId)).nextDueDate).toBe(addDays(today, 8));
  });

  it("membatalkan pembayaran yang membuka isolir mengembalikan status isolir & mengantrekan isolir", async () => {
    const s = await makeSubscription({ status: "isolated", nextDueDate: addDays(today, -12), isolatedSince: addDays(today, -11) });
    const p = (await j(pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }))).payment;
    expect((await loadSub(s.subscriptionId)).status).toBe("active");

    const body = await j(admin(`/api/payments/${p.id}/void`, { method: "POST", body: { reason: "Salah pelanggan" } }));
    expect(body).toMatchObject({ reIsolated: true, networkAction: "isolate" });
    expect(await loadSub(s.subscriptionId)).toMatchObject({
      status: "isolated",
      nextDueDate: addDays(today, -12),
      isolatedSince: addDays(today, -11),
    });
    expect(net.calls).toContainEqual({ action: "isolate", subscriptionId: s.subscriptionId, reason: "manual", actorUserId: expect.any(String) });
  });

  it("jatuh tempo yang sudah diubah di luar kasir tidak bisa dikembalikan otomatis", async () => {
    const s = await makeSubscription({});
    const p = (await j(pay(kasir, { subscriptionId: s.subscriptionId, method: "cash" }))).payment;
    await db.update(subscriptions).set({ nextDueDate: addDays(today, 90) }).where(eq(subscriptions.id, s.subscriptionId));
    const res = await admin(`/api/payments/${p.id}/void`, { method: "POST", body: { reason: "Salah input" } });
    expect(res.status).toBe(409);
    expect((await j(res)).error).toMatch(/berubah/);
    expect((await admin(`/api/payments/${randomUUID()}/void`, { method: "POST", body: { reason: "Salah input" } })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
describe("kasir: riwayat, detail & rekap setoran", () => {
  let cashByKasir2: string;
  let voided: string;

  beforeAll(async () => {
    const a = await makeSubscription({});
    const b = await makeSubscription({});
    cashByKasir2 = (await j(pay(kasir3, { subscriptionId: a.subscriptionId, method: "cash", periods: 2 }))).payment.id;
    await pay(kasir3, { subscriptionId: b.subscriptionId, method: "transfer", cashAccountId: rekening, proofDate: today });
    const v = (await j(pay(kasir3, { subscriptionId: b.subscriptionId, method: "cash" }))).payment.id;
    expect((await admin(`/api/payments/${v}/void`, { method: "POST", body: { reason: "Dobel" } })).status).toBe(200);
    voided = v;
  });

  it("filter tanggal, metode, kasir, akun kas, status & pelanggan + total", async () => {
    const all = await j(kasir(`/api/payments?from=${today}&to=${today}&cashierStaffId=${kasir3StaffId}&pageSize=100`));
    expect(all.total).toBe(3);
    expect(all.totals).toMatchObject({ validCount: 2, validAmount: 360_000, voidCount: 1, voidAmount: 120_000 });
    expect(all.totals.byMethod).toEqual([
      { method: "cash", count: 1, amount: 240_000 },
      { method: "transfer", count: 1, amount: 120_000 },
    ]);

    const cash = await j(kasir(`/api/payments?from=${today}&to=${today}&cashierStaffId=${kasir3StaffId}&method=cash&status=valid`));
    expect(cash.items.map((i: { id: string }) => i.id)).toEqual([cashByKasir2]);
    expect(cash.items[0]).toMatchObject({ cashierName: "Kasir Uji kasir", cashAccountName: "Kas Tunai", periods: 2 });

    const bank = await j(kasir(`/api/payments?cashierStaffId=${kasir3StaffId}&cashAccountId=${rekening}`));
    expect(bank.items.every((i: { cashAccountId: string }) => i.cashAccountId === rekening)).toBe(true);
    expect(bank.total).toBe(1);

    const onlyVoid = await j(kasir(`/api/payments?cashierStaffId=${kasir3StaffId}&status=void`));
    expect(onlyVoid.items.map((i: { id: string }) => i.id)).toEqual([voided]);

    const yesterday = await j(kasir(`/api/payments?to=${addDays(today, -1)}&cashierStaffId=${kasir3StaffId}`));
    expect(yesterday.total).toBe(0);

    const [row] = await db.select({ customerId: payments.customerId, code: payments.code }).from(payments).where(eq(payments.id, cashByKasir2));
    const byCustomer = await j(kasir(`/api/payments?customerId=${row!.customerId}`));
    expect(byCustomer.items.map((i: { id: string }) => i.id)).toEqual([cashByKasir2]);
    const byCode = await j(kasir(`/api/payments?q=${row!.code}`));
    expect(byCode.items.map((i: { id: string }) => i.id)).toEqual([cashByKasir2]);
  });

  it("detail untuk kuitansi: data perusahaan, pelanggan & status batal", async () => {
    const d = await j(kasir(`/api/payments/${cashByKasir2}`));
    expect(d).toMatchObject({
      id: cashByKasir2,
      company: { name: "OMVI Uji Kasir", phone: "081200000000" },
      customerAddress: expect.stringContaining("Jl. Contoh Kasir"),
      subscription: { status: "active" },
      voidBlockedReason: null,
    });
    expect(d.confirmation).toMatchObject({ channel: "manual", status: "manual_pending" });
    expect(d.confirmation.waMeLink).toMatch(/^https:\/\/wa\.me\//);
    expect((await kasir(`/api/payments/${randomUUID()}`)).status).toBe(404);
  });

  it("rekap setoran harian per kasir & metode; yang dibatalkan terpisah", async () => {
    const recap = await j(kasir(`/api/payments/recap?date=${today}`));
    expect(recap.date).toBe(today);
    const k2 = recap.cashiers.find((k: { cashierStaffId: string }) => k.cashierStaffId === kasir3StaffId);
    expect(k2).toMatchObject({ cashierName: "Kasir Uji kasir", count: 2, amount: 360_000, cashAmount: 240_000 });
    expect(k2.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "cash", cashAccountName: "Kas Tunai", count: 1, amount: 240_000 }),
        expect.objectContaining({ method: "transfer", cashAccountName: "Rekening Transfer", count: 1, amount: 120_000 }),
      ]),
    );

    // Total rekap = semua pembayaran sah yang dibayar hari ini (termasuk dari tes lain)
    const [expected] = await db
      .select({
        valid: sql<number>`coalesce(sum(${payments.amount}) filter (where ${payments.voidedAt} is null), 0)::float8`,
        voided: sql<number>`count(*) filter (where ${payments.voidedAt} is not null)::int`,
      })
      .from(payments)
      .where(sql`(${payments.paidAt} at time zone 'Asia/Jakarta')::date = ${today}::date`);
    expect(recap.totals.amount).toBe(expected!.valid);
    expect(recap.voided.count).toBe(expected!.voided);
    expect(recap.totals.byMethod.reduce((s: number, m: { amount: number }) => s + m.amount, 0)).toBe(expected!.valid);

    const empty = await j(admin(`/api/payments/recap?date=2020-01-01`));
    expect(empty).toMatchObject({ cashiers: [], totals: { count: 0, amount: 0 }, voided: { count: 0, amount: 0 } });
    expect((await kasir("/api/payments/recap?date=kemarin")).status).toBe(400);
  });
});
