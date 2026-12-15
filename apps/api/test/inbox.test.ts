/**
 * Uji Kotak Masuk WhatsApp: webhook pesan masuk (tanda tangan, dedupe, aturan abaikan, pencocokan nomor),
 * balasan otomatis berbasis kata kunci, mode manual (tidak ada pengiriman nyata), RBAC, dan retensi.
 * Data fiktif: nomor 62812000xxxx, pelanggan "Pelanggan Contoh Inbox", email *@test.local.
 * Semua data uji dihapus lagi di akhir.
 */
import { and, eq, inArray, like } from "@omvi/db";
import { purgeInboxBefore } from "@omvi/db";
import { auditLogs, counters, customers, inboxConversations, inboxMessages, messageOutbox, messageTemplates, packages, settings, staff, staffRoles, subscriptions, ticketEvents, tickets } from "@omvi/db/schema";
import { signWahaWebhook, WAHA_HMAC_ALGORITHM_HEADER, WAHA_HMAC_HEADER } from "@omvi/waha";
import { DEFAULT_INBOX_SETTINGS } from "@omvi/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
const KEY = "kunci-hmac-webhook-inbox-uji-0123";
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

async function makeUser(email: string, name: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name, email, password });
  const [row] = await db.insert(staff).values({ name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password, staffId: row!.id };
}

async function login(email: string, password: string): Promise<Client> {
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
  return async (path, init = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
}

const post = (c: Client, path: string, body?: unknown) => c(path, { method: "POST", body: body ?? {} });
const put = (c: Client, path: string, body: unknown) => c(path, { method: "PUT", body });

let owner: Client;
let admin: Client;
let kasir: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let adminStaff = "";
let pkgId = "";
const madeCustomers: string[] = [];

// Nomor uji: 62812000 + 4 digit
const P = { single: "6281200007001", single2: "6281200007002", shared: "6281200007003", unknown: "6281200007004", noSub: "6281200007005", other: "6281200007006" } as const;

async function makeCustomer(code: string, phone: string | null, opts: { subs?: number; name?: string } = {}) {
  const [cu] = await db.insert(customers).values({ code, name: opts.name ?? `Pelanggan Contoh Inbox ${code}`, phone }).returning();
  madeCustomers.push(cu!.id);
  const subIds: string[] = [];
  for (let i = 0; i < (opts.subs ?? 1); i++) {
    const [s] = await db
      .insert(subscriptions)
      .values({ customerId: cu!.id, packageId: pkgId, status: "active", pppoeUsername: `uji-ib-${code}-${i}`, nextDueDate: "2099-01-06" })
      .returning();
    subIds.push(s!.id);
  }
  return { id: cu!.id, subIds };
}

let seq = 0;
function waMessage(from: string, body: string, extra: Record<string, unknown> = {}) {
  seq += 1;
  return {
    event: "message",
    session: "default",
    payload: { id: `false_${from}@c.us_UJIINBOX${String(seq).padStart(6, "0")}`, from: `${from}@c.us`, fromMe: false, body, hasMedia: false, timestamp: 1_800_000_000 + seq, ...extra },
  };
}
const sign = (raw: string, key = KEY) => ({ [WAHA_HMAC_HEADER]: signWahaWebhook(raw, key), [WAHA_HMAC_ALGORITHM_HEADER]: "sha512" });
async function hook(envelope: unknown) {
  const raw = JSON.stringify(envelope);
  return app.request("/api/webhooks/waha", { method: "POST", headers: { "content-type": "application/json", ...sign(raw) }, body: raw });
}
async function receive(from: string, body: string, extra: Record<string, unknown> = {}) {
  const res = await hook(waMessage(from, body, extra));
  expect(res.status, await res.clone().text()).toBe(200);
  return j(res);
}

async function putInbox(patch: Record<string, unknown>) {
  const value = { ...DEFAULT_INBOX_SETTINGS, ...patch };
  await db.insert(settings).values({ key: "inbox", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
const conversationOf = async (msisdn: string) => (await db.select().from(inboxConversations).where(eq(inboxConversations.msisdn, msisdn)))[0];
const outboxOf = async (conversationId: string) => db.select().from(messageOutbox).where(and(inArray(messageOutbox.refType, ["inbox", "inbox_auto"]), eq(messageOutbox.refId, conversationId)));

beforeAll(async () => {
  process.env.WAHA_WEBHOOK_HMAC_KEY = KEY;
  const [o, a, k, n, t, s] = await Promise.all([
    makeUser("ib-owner@test.local", "Uji Inbox Owner", ["owner"]),
    makeUser("ib-admin@test.local", "Uji Inbox Admin", ["admin"]),
    makeUser("ib-kasir@test.local", "Uji Inbox Kasir", ["kasir"]),
    makeUser("ib-noc@test.local", "Uji Inbox NOC", ["noc"]),
    makeUser("ib-teknisi@test.local", "Uji Inbox Teknisi", ["teknisi"]),
    makeUser("ib-sales@test.local", "Uji Inbox Sales", ["sales"]),
  ]);
  adminStaff = a.staffId;
  const clients = await Promise.all([o, a, k, n, t, s].map((u) => login(u.email, u.password)));
  [owner, admin, kasir, noc, teknisi, sales] = clients as [Client, Client, Client, Client, Client, Client];
  pkgId = (await db.select().from(packages).where(eq(packages.name, "15 Mbps")))[0]!.id;
  await makeCustomer("TSTIB-01", "0812-0000-7001");
  await makeCustomer("TSTIB-02", "+62 812 0000 7002", { subs: 2 });
  await makeCustomer("TSTIB-03", "081200007003");
  await makeCustomer("TSTIB-04", "6281200007003");
  const [cu] = await db.insert(customers).values({ code: "TSTIB-05", name: "Pelanggan Contoh Inbox TSTIB-05", phone: "081200007005" }).returning();
  madeCustomers.push(cu!.id);
});

beforeEach(async () => {
  await putInbox({});
});

afterAll(async () => {
  process.env.WAHA_WEBHOOK_HMAC_KEY = "";
  try {
    const convs = await db.select({ id: inboxConversations.id }).from(inboxConversations).where(like(inboxConversations.msisdn, "62812000070%"));
    const ids = convs.map((c) => c.id);
    if (ids.length) await db.delete(messageOutbox).where(and(inArray(messageOutbox.refType, ["inbox", "inbox_auto"]), inArray(messageOutbox.refId, ids)));
    if (madeCustomers.length) {
      const ts = await db.select({ id: tickets.id }).from(tickets).where(inArray(tickets.customerId, madeCustomers));
      const tids = ts.map((t) => t.id);
      if (tids.length) await db.delete(messageOutbox).where(and(eq(messageOutbox.refType, "ticket"), inArray(messageOutbox.refId, tids)));
      await db.delete(inboxConversations).where(like(inboxConversations.msisdn, "62812000070%"));
      if (tids.length) {
        await db.delete(ticketEvents).where(inArray(ticketEvents.ticketId, tids));
        await db.delete(tickets).where(inArray(tickets.id, tids));
      }
      await db.delete(subscriptions).where(inArray(subscriptions.customerId, madeCustomers));
      await db.delete(customers).where(inArray(customers.id, madeCustomers));
    } else {
      await db.delete(inboxConversations).where(like(inboxConversations.msisdn, "62812000070%"));
    }
    await db.delete(counters).where(like(counters.key, "ticket:%"));
    await db.delete(settings).where(eq(settings.key, "inbox"));
    await db.delete(auditLogs).where(like(auditLogs.action, "inbox.%"));
  } finally {
    await pool.end();
  }
});

describe("webhook pesan masuk", () => {
  it("ditolak tanpa kunci di server, tanpa tanda tangan, atau tanda tangan salah", async () => {
    const raw = JSON.stringify(waMessage(P.unknown, "halo"));
    process.env.WAHA_WEBHOOK_HMAC_KEY = "";
    expect((await app.request("/api/webhooks/waha", { method: "POST", headers: sign(raw), body: raw })).status).toBe(503);
    process.env.WAHA_WEBHOOK_HMAC_KEY = KEY;
    expect((await app.request("/api/webhooks/waha", { method: "POST", body: raw })).status).toBe(401);
    expect((await app.request("/api/webhooks/waha", { method: "POST", headers: sign(raw, "kunci-lain-yang-panjang-sekali"), body: raw })).status).toBe(401);
    expect(await conversationOf(P.unknown)).toBeUndefined();
  });

  it("menyimpan pesan, dedupe berdasarkan id pesan WAHA", async () => {
    const env = waMessage(P.unknown, "Selamat pagi");
    expect((await j(hook(env))).inbox).toBe("stored");
    expect((await j(hook(env))).inbox).toBe("duplicate");
    // event message.any dengan id yang sama juga tidak menggandakan
    expect((await j(hook({ ...env, event: "message.any" }))).inbox).toBe("duplicate");
    const conv = (await conversationOf(P.unknown))!;
    const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, conv.id));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ body: "Selamat pagi", hasMedia: false, readAt: null });
  });

  it("mengabaikan pesan sendiri, grup, status, channel, dan sesi lain", async () => {
    const before = (await db.select().from(inboxMessages)).length;
    expect((await receive(P.other, "x", { fromMe: true })).reason).toBe("from_me");
    expect((await receive(P.other, "x", { from: "120363000000@g.us" })).reason).toBe("group");
    expect((await receive(P.other, "x", { from: "status@broadcast" })).reason).toBe("status");
    expect((await receive(P.other, "x", { from: "12345@newsletter" })).reason).toBe("channel");
    const other = waMessage(P.other, "x");
    const res = await hook({ ...other, session: "sesi-lain" });
    expect((await res.json()) as any).toMatchObject({ ignored: "session" });
    expect(await conversationOf(P.other)).toBeUndefined();
    expect((await db.select().from(inboxMessages)).length).toBe(before);
  });

  it("payload pesan tidak valid ditolak 400", async () => {
    const res = await hook({ event: "message", session: "default", payload: { body: "tanpa id" } });
    expect(res.status).toBe(400);
  });

  it("pencocokan nomor: satu pelanggan, ambigu, tidak dikenal", async () => {
    await receive(P.single, "halo");
    await receive(P.shared, "halo");
    await receive(P.unknown, "halo lagi");
    const s = (await conversationOf(P.single))!;
    const a = (await conversationOf(P.shared))!;
    const u = (await conversationOf(P.unknown))!;
    expect(s.matchState).toBe("single");
    expect(s.customerId).not.toBeNull();
    expect(a).toMatchObject({ matchState: "ambiguous", customerId: null });
    expect(u).toMatchObject({ matchState: "none", customerId: null });
  });

  it("hanya metadata media yang disimpan", async () => {
    await receive(P.single2, "", { hasMedia: true, media: { mimetype: "image/jpeg", filename: "foto.jpg", size: 2048, url: "http://127.0.0.1/x", data: "QUJD" } });
    const conv = (await conversationOf(P.single2))!;
    const [m] = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, conv.id));
    expect(m).toMatchObject({ hasMedia: true, mediaMeta: { mimetype: "image/jpeg", filename: "foto.jpg", size: 2048 } });
    expect(JSON.stringify(m)).not.toContain("QUJD");
  });

  it("balasan otomatis mati (bawaan): tidak ada balasan atau tiket", async () => {
    await receive(P.single, "TAGIHAN");
    await receive(P.single, "GANGGUAN");
    const conv = (await conversationOf(P.single))!;
    expect((await outboxOf(conv.id)).filter((o) => o.refType === "inbox_auto")).toHaveLength(0);
    expect(await db.select().from(tickets).where(eq(tickets.customerId, conv.customerId!))).toHaveLength(0);
  });
});

describe("balasan otomatis", () => {
  it("TAGIHAN ke satu pelanggan: rincian tagihan, nama disamarkan, mode manual (tidak terkirim)", async () => {
    await putInbox({ autoReply: true });
    const r = await receive("6281200007001", "tagihan");
    expect(r.inbox).toBe("stored");
    const conv = (await conversationOf("6281200007001"))!;
    const out = (await outboxOf(conv.id)).filter((o) => o.templateKey === "INBOX_TAGIHAN");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ status: "manual_pending", channel: "manual", refType: "inbox_auto" });
    expect(out[0]!.body).toContain("15 Mbps");
    expect(out[0]!.body).not.toContain("TSTIB-01");
    expect(out[0]!.body).not.toContain("Pelanggan Contoh Inbox TSTIB-01");
    const [m] = await db.select().from(inboxMessages).where(and(eq(inboxMessages.conversationId, conv.id), eq(inboxMessages.body, "tagihan")));
    expect(m!.autoAction).toBe("bill");
  });

  it("TAGIHAN/GANGGUAN dari nomor ambigu atau tidak dikenal: balasan generik tanpa data pelanggan", async () => {
    await putInbox({ autoReply: true });
    for (const phone of [P.shared, P.unknown]) {
      await receive(phone, "CEK");
      await receive(phone, "GANGGUAN");
      const conv = (await conversationOf(phone))!;
      const out = (await outboxOf(conv.id)).filter((o) => o.refType === "inbox_auto");
      expect(out.length).toBeGreaterThan(0);
      for (const o of out) {
        expect(o.templateKey).toBe("INBOX_TIDAK_DIKENAL");
        expect(o.body).not.toMatch(/Mbps|TSTIB|Pelanggan Contoh/);
      }
    }
    // tidak ada tiket untuk pelanggan bernomor ganda
    const shared = await db.select({ id: customers.id }).from(customers).where(inArray(customers.code, ["TSTIB-03", "TSTIB-04"]));
    expect(await db.select().from(tickets).where(inArray(tickets.customerId, shared.map((c) => c.id)))).toHaveLength(0);
  });

  it("GANGGUAN: satu tiket (saluran WhatsApp), berikutnya jadi komentar di tiket aktif", async () => {
    await putInbox({ autoReply: true, perSenderLimitPerHour: 20 });
    const phone = "6281200007002";
    await receive(phone, "GANGGUAN internet mati");
    await receive(phone, "gangguan lagi");
    const conv = (await conversationOf(phone))!;
    const rows = await db.select().from(tickets).where(eq(tickets.customerId, conv.customerId!));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "whatsapp", category: "internet_mati", subscriptionId: null }); // 2 layanan: tanpa layanan tertentu
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, rows[0]!.id));
    expect(events.filter((e) => e.kind === "comment")).toHaveLength(1);
    expect(events.find((e) => e.kind === "comment")!.visibility).toBe("internal");
    const replies = (await outboxOf(conv.id)).filter((o) => o.templateKey === "TIKET_DIBUAT");
    expect(replies).toHaveLength(2);
    for (const r of replies) {
      expect(r).toMatchObject({ status: "manual_pending", channel: "manual" });
      expect(r.body).toContain(rows[0]!.code);
    }
    const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, conv.id));
    expect(msgs.filter((m) => m.ticketId === rows[0]!.id)).toHaveLength(2);
  });

  it("GANGGUAN: balasan TIKET_DIBUAT gagal (template nonaktif) tidak membatalkan tiketnya", async () => {
    await putInbox({ autoReply: true, perSenderLimitPerHour: 20 });
    await db.update(messageTemplates).set({ active: false }).where(eq(messageTemplates.key, "TIKET_DIBUAT"));
    try {
      const phone = P.single;
      await receive(phone, "GANGGUAN internet mati total");
      const conv = (await conversationOf(phone))!;
      const rows = await db.select().from(tickets).where(eq(tickets.customerId, conv.customerId!));
      expect(rows).toHaveLength(1);
      const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, conv.id));
      const msg = msgs.find((m) => m.body === "GANGGUAN internet mati total");
      expect(msg).toMatchObject({ autoAction: "ticket", ticketId: rows[0]!.id });
      expect((await outboxOf(conv.id)).filter((o) => o.templateKey === "TIKET_DIBUAT")).toHaveLength(0);
    } finally {
      await db.update(messageTemplates).set({ active: true }).where(eq(messageTemplates.key, "TIKET_DIBUAT"));
    }
  });

  it("GANGGUAN webhook diulang (id sama) tidak membuat tiket ganda", async () => {
    await putInbox({ autoReply: true });
    const env = waMessage(P.single, "GANGGUAN");
    await hook(env);
    await hook(env);
    const conv = (await conversationOf(P.single))!;
    const rows = await db.select().from(tickets).where(eq(tickets.customerId, conv.customerId!));
    expect(rows.length).toBe(1);
  });

  it("MENU dan pesan tak dikenal: teks menu; di luar jam kerja: pemberitahuan jam layanan", async () => {
    await putInbox({ autoReply: true, perSenderLimitPerHour: 20 });
    await receive(P.unknown, "MENU");
    await receive(P.unknown, "halo apa kabar");
    let conv = (await conversationOf(P.unknown))!;
    const menus = (await outboxOf(conv.id)).filter((o) => o.templateKey === "INBOX_MENU");
    expect(menus.length).toBeGreaterThanOrEqual(2);
    expect(menus[0]!.body).toContain("TAGIHAN");
    expect(menus[0]!.body).toContain("GANGGUAN");
    // di luar jam kerja: tidak ada hari layanan
    await putInbox({ autoReply: true, perSenderLimitPerHour: 20, officeHours: { enabled: true, days: [], start: "08:00", end: "17:00" } });
    await receive(P.unknown, "ada orang?");
    conv = (await conversationOf(P.unknown))!;
    expect((await outboxOf(conv.id)).some((o) => o.templateKey === "INBOX_DILUAR_JAM")).toBe(true);
  });

  it("batas balasan otomatis per pengirim per jam", async () => {
    await putInbox({ autoReply: true, perSenderLimitPerHour: 2 });
    const phone = "6281200007006";
    for (let i = 0; i < 4; i++) await receive(phone, "MENU");
    const conv = (await conversationOf(phone))!;
    expect((await outboxOf(conv.id)).filter((o) => o.refType === "inbox_auto")).toHaveLength(2);
    const msgs = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, conv.id));
    expect(msgs).toHaveLength(4);
    expect(msgs.filter((m) => m.autoAction === "rate_limited")).toHaveLength(2);
  });

  it("pelanggan tanpa layanan berjalan tidak mendapat data tagihan", async () => {
    await putInbox({ autoReply: true });
    const cu = (await db.select().from(customers).where(eq(customers.code, "TSTIB-05")))[0]!;
    await receive(P.noSub, "TAGIHAN");
    const conv = (await conversationOf(P.noSub))!;
    expect(conv.customerId).toBe(cu.id);
    const out = (await outboxOf(conv.id)).filter((o) => o.refType === "inbox_auto");
    expect(out.map((o) => o.templateKey)).toEqual(["INBOX_TIDAK_DIKENAL"]);
  });
});

describe("API kotak masuk", () => {
  it("RBAC: teknisi dan sales ditolak, tanpa login 401; admin, kasir, noc, owner boleh", async () => {
    for (const c of [teknisi, sales]) {
      expect((await c("/api/inbox/unread-count")).status).toBe(403);
      expect((await c("/api/inbox/conversations")).status).toBe(403);
    }
    expect((await app.request("/api/inbox/unread-count")).status).toBe(401);
    for (const c of [owner, admin, kasir, noc]) expect((await c("/api/inbox/conversations")).status).toBe(200);
  });

  it("daftar, jumlah belum dibaca, detail, tandai dibaca", async () => {
    await receive("6281200007002", "pesan untuk daftar");
    const conv = (await conversationOf("6281200007002"))!;
    const list = await j(kasir(`/api/inbox/conversations?q=7002`));
    const item = list.items.find((i: any) => i.id === conv.id);
    expect(item).toMatchObject({ matchState: "single", unreadCount: expect.any(Number), customerCode: "TSTIB-02" });
    expect(item.unreadCount).toBeGreaterThan(0);
    expect((await j(kasir("/api/inbox/unread-count"))).messages).toBeGreaterThan(0);
    const detail = await j(kasir(`/api/inbox/conversations/${conv.id}`));
    expect(detail.messages.length).toBeGreaterThan(0);
    expect(detail.messages.some((m: any) => m.direction === "in" && m.body === "pesan untuk daftar")).toBe(true);
    const read = await j(post(kasir, `/api/inbox/conversations/${conv.id}/read`));
    expect(read.marked).toBeGreaterThan(0);
    const after = await j(kasir(`/api/inbox/conversations/${conv.id}`));
    expect(after.conversation.unreadCount).toBe(0);
    expect((await kasir("/api/inbox/conversations/00000000-0000-4000-8000-000000000099")).status).toBe(404);
    expect((await kasir("/api/inbox/conversations?status=salah")).status).toBe(400);
  });

  it("balas: lewat antrean pesan, manual (wa.me), tidak terkirim sendiri; validasi isi", async () => {
    await receive(P.unknown, "tolong dibantu");
    const conv = (await conversationOf(P.unknown))!;
    expect((await post(noc, `/api/inbox/conversations/${conv.id}/reply`, { text: "   " })).status).toBe(400);
    const res = await post(noc, `/api/inbox/conversations/${conv.id}/reply`, { text: "Baik Kak, kami cek dulu ya." });
    expect(res.status, await res.clone().text()).toBe(201);
    const body: any = await res.json();
    expect(body.sent).toBe(false);
    expect(body.message).toMatchObject({ status: "manual_pending", channel: "manual" });
    expect(body.waMeLink).toContain(`https://wa.me/${P.unknown}`);
    expect(body.text).toBe("Baik Kak, kami cek dulu ya.");
    const [row] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, body.message.id));
    expect(row).toMatchObject({ refType: "inbox", refId: conv.id, status: "manual_pending", sentAt: null });
    // muncul di utas dan menandai pesan masuk dibaca; audit tercatat
    const detail = await j(noc(`/api/inbox/conversations/${conv.id}`));
    expect(detail.messages.some((m: any) => m.direction === "out" && m.waMeLink)).toBe(true);
    expect(detail.conversation.unreadCount).toBe(0);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.action, "inbox.reply"), eq(auditLogs.entityId, conv.id)))).length).toBeGreaterThan(0);
    expect((await post(teknisi, `/api/inbox/conversations/${conv.id}/reply`, { text: "x" })).status).toBe(403);
  });

  it("tautkan pelanggan manual, penanggung jawab, status selesai; pesan baru membuka lagi", async () => {
    await receive(P.shared, "nomor bersama");
    const conv = (await conversationOf(P.shared))!;
    const target = (await db.select().from(customers).where(eq(customers.code, "TSTIB-03")))[0]!;
    expect((await put(kasir, `/api/inbox/conversations/${conv.id}/customer`, { customerId: "bukan-uuid" })).status).toBe(400);
    expect((await put(kasir, `/api/inbox/conversations/${conv.id}/customer`, { customerId: "00000000-0000-4000-8000-000000000099" })).status).toBe(400);
    const linked = await j(put(kasir, `/api/inbox/conversations/${conv.id}/customer`, { customerId: target.id }));
    expect(linked).toMatchObject({ customerId: target.id, matchState: "manual", customerCode: "TSTIB-03" });
    // tautan manual dipertahankan saat pesan baru masuk
    await receive(P.shared, "pesan lagi");
    expect((await conversationOf(P.shared))!).toMatchObject({ customerId: target.id, matchState: "manual" });
    // lepas tautan: kembali ke pencocokan otomatis (ambigu)
    expect(await j(put(kasir, `/api/inbox/conversations/${conv.id}/customer`, { customerId: null }))).toMatchObject({ customerId: null, matchState: "ambiguous" });

    expect((await j(put(admin, `/api/inbox/conversations/${conv.id}/assignee`, { assigneeStaffId: adminStaff }))).assigneeName).toBe("Uji Inbox Admin");
    expect((await put(admin, `/api/inbox/conversations/${conv.id}/assignee`, { assigneeStaffId: "00000000-0000-4000-8000-000000000099" })).status).toBe(400);
    expect((await j(put(admin, `/api/inbox/conversations/${conv.id}/assignee`, { assigneeStaffId: null }))).assigneeStaffId).toBeNull();

    expect((await j(put(noc, `/api/inbox/conversations/${conv.id}/status`, { status: "done" }))).status).toBe("done");
    expect((await j(kasir("/api/inbox/conversations?status=done"))).items.some((i: any) => i.id === conv.id)).toBe(true);
    expect((await j(kasir("/api/inbox/conversations"))).items.some((i: any) => i.id === conv.id)).toBe(false);
    await receive(P.shared, "masih ada pertanyaan");
    expect((await conversationOf(P.shared))!.status).toBe("open");
  });

  it("Buat tiket dari pesan: wajib pelanggan, sekali per pesan, saluran WhatsApp", async () => {
    await receive(P.unknown, "wifi lambat sekali");
    const unknownConv = (await conversationOf(P.unknown))!;
    const [um] = await db.select().from(inboxMessages).where(and(eq(inboxMessages.conversationId, unknownConv.id), eq(inboxMessages.body, "wifi lambat sekali")));
    const input = { category: "lambat", subject: "WiFi lambat sekali", notifyCustomer: false };
    expect((await post(kasir, `/api/inbox/messages/${um!.id}/ticket`, input)).status).toBe(409);

    await receive(P.single2, "wifi lambat sekali");
    const conv = (await conversationOf(P.single2))!;
    const [m] = await db.select().from(inboxMessages).where(and(eq(inboxMessages.conversationId, conv.id), eq(inboxMessages.body, "wifi lambat sekali")));
    expect((await post(kasir, `/api/inbox/messages/${m!.id}/ticket`, { ...input, subject: "x" })).status).toBe(400);
    expect((await post(teknisi, `/api/inbox/messages/${m!.id}/ticket`, input)).status).toBe(403);
    expect((await post(kasir, `/api/inbox/messages/${m!.id}/ticket`, { ...input, subscriptionId: "00000000-0000-4000-8000-000000000099" })).status).toBe(400);
    const res = await post(kasir, `/api/inbox/messages/${m!.id}/ticket`, input);
    expect(res.status, await res.clone().text()).toBe(201);
    const created: any = await res.json();
    const [t] = await db.select().from(tickets).where(eq(tickets.id, created.ticket.id));
    expect(t).toMatchObject({ channel: "whatsapp", category: "lambat", customerId: conv.customerId });
    expect((await post(kasir, `/api/inbox/messages/${m!.id}/ticket`, input)).status).toBe(409);
    const detail = await j(kasir(`/api/inbox/conversations/${conv.id}`));
    expect(detail.messages.find((x: any) => x.id === m!.id).ticketId).toBe(created.ticket.id);
  });

  it("unduh percakapan: hanya admin/owner, tercatat di audit log", async () => {
    await receive(P.unknown, "untuk diunduh");
    const conv = (await conversationOf(P.unknown))!;
    expect((await kasir(`/api/inbox/conversations/${conv.id}/export`)).status).toBe(403);
    expect((await noc(`/api/inbox/conversations/${conv.id}/export`)).status).toBe(403);
    const res = await admin(`/api/inbox/conversations/${conv.id}/export`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(((await res.json()) as any).messages.length).toBeGreaterThan(0);
    expect((await owner(`/api/inbox/conversations/${conv.id}/export`)).status).toBe(200);
    expect((await db.select().from(auditLogs).where(and(eq(auditLogs.action, "inbox.export"), eq(auditLogs.entityId, conv.id)))).length).toBe(2);
  });
});

describe("pengaturan & retensi", () => {
  it("pengaturan inbox divalidasi (kata kunci ganda ditolak)", async () => {
    const ok = await put(owner, "/api/settings/inbox", { ...DEFAULT_INBOX_SETTINGS });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const dup = await put(owner, "/api/settings/inbox", { ...DEFAULT_INBOX_SETTINGS, keywords: { bill: ["tagihan"], ticket: ["Tagihan"], menu: ["menu"] } });
    expect(dup.status).toBe(400);
    const multi = await put(owner, "/api/settings/inbox", { ...DEFAULT_INBOX_SETTINGS, keywords: { bill: ["cek tagihan"], ticket: ["gangguan"], menu: ["menu"] } });
    expect(multi.status).toBe(400);
    expect((await put(admin, "/api/settings/inbox", { ...DEFAULT_INBOX_SETTINGS })).status).toBe(403);
  });

  it("template inbox tersedia dan bisa diedit", async () => {
    const res = await j(owner("/api/message-templates"));
    const keys = (Array.isArray(res) ? res : res.items).map((t: any) => t.key);
    for (const k of ["INBOX_MENU", "INBOX_TAGIHAN", "INBOX_TIDAK_DIKENAL", "INBOX_DILUAR_JAM", "INBOX_BALAS"]) expect(keys).toContain(k);
  });

  it("retensi menghapus pesan lama dan percakapan yang kosong, mempertahankan yang baru", async () => {
    const [oldConv] = await db.insert(inboxConversations).values({ msisdn: "6281200007091", lastMessageAt: new Date("2020-01-01T00:00:00Z") }).returning();
    const [liveConv] = await db.insert(inboxConversations).values({ msisdn: "6281200007092", lastMessageAt: new Date("2020-01-01T00:00:00Z") }).returning();
    await db.insert(inboxMessages).values([
      { conversationId: oldConv!.id, wahaId: "UJIINBOX-OLD-1", body: "lama", receivedAt: new Date("2020-01-01T00:00:00Z") },
      { conversationId: liveConv!.id, wahaId: "UJIINBOX-OLD-2", body: "lama", receivedAt: new Date("2020-01-02T00:00:00Z") },
      { conversationId: liveConv!.id, wahaId: "UJIINBOX-NEW-1", body: "baru", receivedAt: new Date() },
    ]);
    const oldAt = new Date("2020-01-01T00:00:00Z");
    const mkOut = (refType: string, refId: string, dedupeKey: string, createdAt: Date) =>
      ({ channel: "manual", toChatId: "6281200007091", body: "balasan uji retensi", status: "manual_done", refType, refId, dedupeKey, createdAt }) as const;
    await db.insert(messageOutbox).values([
      mkOut("inbox_auto", oldConv!.id, "ujiinbox-ret-auto-old", oldAt),
      mkOut("inbox", oldConv!.id, "ujiinbox-ret-staf-old", oldAt),
      mkOut("inbox_auto", liveConv!.id, "ujiinbox-ret-auto-new", new Date()),
      mkOut("ticket", oldConv!.id, "ujiinbox-ret-lain-old", oldAt),
    ]);
    const cutoff = new Date(Date.now() - 365 * 86_400_000);
    const first = await purgeInboxBefore(db, cutoff);
    expect(first.replies).toBe(2);
    const left = await db.select({ k: messageOutbox.dedupeKey }).from(messageOutbox).where(like(messageOutbox.dedupeKey, "ujiinbox-ret-%"));
    expect(left.map((r) => r.k).sort()).toEqual(["ujiinbox-ret-auto-new", "ujiinbox-ret-lain-old"]);
    await db.delete(messageOutbox).where(like(messageOutbox.dedupeKey, "ujiinbox-ret-%"));
    expect(first.messages).toBeGreaterThanOrEqual(2);
    expect(first.conversations).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(inboxConversations).where(eq(inboxConversations.id, oldConv!.id))).toHaveLength(0);
    const rest = await db.select().from(inboxMessages).where(eq(inboxMessages.conversationId, liveConv!.id));
    expect(rest.map((m) => m.wahaId)).toEqual(["UJIINBOX-NEW-1"]);
    // idempoten
    expect(await purgeInboxBefore(db, cutoff)).toEqual({ messages: 0, conversations: 0, replies: 0 });
  });
});
