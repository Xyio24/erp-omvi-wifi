/**
 * Uji API helpdesk / tiket terhadap database uji `<db>_test`.
 * Data fiktif: email *@test.local, pelanggan "Pelanggan Contoh Tiket", nomor 62812000xxxx.
 * Semua data uji dihapus lagi di akhir supaya tidak mengganggu file tes lain.
 */
import { DEFAULT_SLA_HOURS, ticketYymm } from "@omvi/core";
import { and, eq, inArray, like } from "@omvi/db";
import {
  attachments,
  auditLogs,
  counters,
  customers,
  messageOutbox,
  messageTemplates,
  packages,
  settings,
  staff,
  staffRoles,
  subscriptions,
  ticketEvents,
  tickets,
  waTargets,
  workOrders,
} from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { notifyTicket, resolveTicketForWorkOrder } from "../src/services/tickets";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const H = 3_600_000;
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000099";

async function makeUser(email: string, name: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name, email, password });
  const [row] = await db.insert(staff).values({ name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password, staffId: row!.id, userId: user.id };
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
const patch = (c: Client, path: string, body: unknown) => c(path, { method: "PATCH", body });
const put = (c: Client, path: string, body: unknown) => c(path, { method: "PUT", body });

let owner: Client;
let admin: Client;
let noc: Client;
let kasir: Client;
let techA: Client;
let techB: Client;
let sales: Client;
let adminStaff = "";
let kasirStaff = "";
let kasirUserId = "";
let techAStaff = "";
let techBStaff = "";
let ownerUserId = "";
let pkgId = "";
const madeCustomers: string[] = [];
const madeTickets: string[] = [];

async function makeCustomer(n: number, opts: { phone?: string | null; subscriptions?: number } = {}) {
  const [cu] = await db
    .insert(customers)
    .values({
      code: `TSTTK-${String(n).padStart(2, "0")}`,
      name: `Pelanggan Contoh Tiket ${n}`,
      phone: opts.phone === undefined ? `62812000${String(1000 + n)}` : opts.phone,
    })
    .returning();
  madeCustomers.push(cu!.id);
  const subs: string[] = [];
  for (let i = 0; i < (opts.subscriptions ?? 1); i++) {
    const [s] = await db
      .insert(subscriptions)
      .values({ customerId: cu!.id, packageId: pkgId, status: "active", pppoeUsername: `uji-tk-${n}-${i}` })
      .returning();
    subs.push(s!.id);
  }
  return { customerId: cu!.id, subscriptionIds: subs };
}

async function createTicket(client: Client, body: Record<string, unknown>, expectStatus = 201) {
  const res = await post(client, "/api/tickets", { category: "internet_mati", subject: "Internet mati sejak pagi", ...body });
  expect(res.status, await res.clone().text()).toBe(expectStatus);
  const data = await j(res);
  if (expectStatus === 201) madeTickets.push(data.id);
  return data;
}

const messagesOf = (ticketId: string, templateKey?: string) =>
  db
    .select()
    .from(messageOutbox)
    .where(and(eq(messageOutbox.refType, "ticket"), eq(messageOutbox.refId, ticketId), templateKey ? eq(messageOutbox.templateKey, templateKey) : undefined));

beforeAll(async () => {
  const [o, a, n, k, ta, tb, s] = await Promise.all([
    makeUser("tk-owner@test.local", "Uji Tiket Owner", ["owner"]),
    makeUser("tk-admin@test.local", "Uji Tiket Admin", ["admin"]),
    makeUser("tk-noc@test.local", "Uji Tiket NOC", ["noc"]),
    makeUser("tk-kasir@test.local", "Uji Tiket Kasir", ["kasir"]),
    makeUser("tk-teknisi-a@test.local", "Teknisi Contoh Tiket A", ["teknisi"]),
    makeUser("tk-teknisi-b@test.local", "Teknisi Contoh Tiket B", ["teknisi"]),
    makeUser("tk-sales@test.local", "Sales Contoh Tiket", ["sales"]),
  ]);
  adminStaff = a.staffId;
  kasirStaff = k.staffId;
  kasirUserId = k.userId;
  techAStaff = ta.staffId;
  techBStaff = tb.staffId;
  ownerUserId = o.userId;
  [owner, admin, noc, kasir, techA, techB, sales] = await Promise.all([
    login(o.email, o.password),
    login(a.email, a.password),
    login(n.email, n.password),
    login(k.email, k.password),
    login(ta.email, ta.password),
    login(tb.email, tb.password),
    login(s.email, s.password),
  ]);
  pkgId = (await db.select().from(packages).where(eq(packages.name, "15 Mbps")))[0]!.id;
});

afterAll(async () => {
  try {
    const ids = madeTickets.length ? madeTickets : [UNKNOWN_ID];
    const woRows = await db.select({ id: ticketEvents.workOrderId }).from(ticketEvents).where(inArray(ticketEvents.ticketId, ids));
    const woIds = [...new Set(woRows.flatMap((r) => (r.id ? [r.id] : [])))];
    await db.delete(messageOutbox).where(and(eq(messageOutbox.refType, "ticket"), inArray(messageOutbox.refId, ids)));
    await db.delete(attachments).where(and(eq(attachments.ownerType, "ticket"), inArray(attachments.ownerId, ids)));
    await db.delete(tickets).where(inArray(tickets.id, ids));
    if (woIds.length) {
      await db.delete(messageOutbox).where(and(eq(messageOutbox.refType, "work_order"), inArray(messageOutbox.refId, woIds)));
      await db.delete(workOrders).where(inArray(workOrders.id, woIds));
    }
    await db.delete(staff).where(eq(staff.name, "Teknisi Contoh Tiket C"));
    if (madeCustomers.length) {
      await db.delete(subscriptions).where(inArray(subscriptions.customerId, madeCustomers));
      await db.delete(customers).where(inArray(customers.id, madeCustomers));
    }
    await db.delete(counters).where(like(counters.key, "ticket:%"));
    await db.delete(settings).where(eq(settings.key, "helpdesk"));
    await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "technician_group"));
  } finally {
    await pool.end();
  }
});

// ---------------------------------------------------------------------------

describe("tiket: akses", () => {
  it("wajib login; sales tidak punya akses; teknisi tanpa tiket melihat daftar kosong dan tidak bisa membuat", async () => {
    expect((await app.request("/api/tickets")).status).toBe(401);
    for (const path of ["/api/tickets", "/api/tickets/board", "/api/tickets/summary"]) expect((await sales(path)).status, path).toBe(403);
    expect((await post(sales, "/api/tickets", { category: "lainnya", subject: "Uji sales" })).status).toBe(403);

    expect((await techA("/api/tickets")).status).toBe(200);
    expect((await j(techA("/api/tickets"))).total).toBe(0);
    expect((await post(techA, "/api/tickets", { category: "lainnya", subject: "Uji teknisi" })).status).toBe(403);
    expect((await techA("/api/tickets/options")).status).toBe(403);
    expect((await sales("/api/tickets/options")).status).toBe(403);
  });

  it("admin, NOC, kasir, owner boleh membuat; ID tidak valid dijawab 400, tidak ada dijawab 404", async () => {
    for (const c of [owner, admin, noc, kasir]) await createTicket(c, { subject: "Uji akses pembuat tiket" });
    expect((await admin("/api/tickets/bukan-uuid")).status).toBe(400);
    expect((await admin(`/api/tickets/${UNKNOWN_ID}`)).status).toBe(404);
  });
});

describe("tiket: pembuatan", () => {
  it("nomor TKT-YYMM-NNNN, SLA sesuai prioritas, event & audit tercatat", async () => {
    const before = Date.now();
    const t = await createTicket(admin, { priority: "urgent", channel: "whatsapp", subject: "Uji nomor dan SLA", notifyCustomer: false });
    expect(t.code).toMatch(new RegExp(`^TKT-${ticketYymm()}-\\d{4}$`));
    expect(t.status).toBe("open");
    expect(t.channel).toBe("whatsapp");
    expect(new Date(t.slaDueAt).getTime() - new Date(t.slaStartedAt).getTime()).toBe(DEFAULT_SLA_HOURS.urgent * H);
    expect(new Date(t.slaStartedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(t.slaBreached).toBe(false);
    expect(t.sla.tone).toBe("ok");
    expect(t.events.map((e: any) => e.kind)).toEqual(["created"]);
    expect(t.createdByName).toBe("Uji Tiket Admin");
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "ticket.create"), eq(auditLogs.entityId, t.id)));
    expect(audits).toHaveLength(1);

    const normal = await createTicket(admin, { subject: "Uji SLA normal", notifyCustomer: false });
    expect(new Date(normal.slaDueAt).getTime() - new Date(normal.slaStartedAt).getTime()).toBe(24 * H);
    const low = await createTicket(admin, { priority: "low", subject: "Uji SLA rendah", notifyCustomer: false });
    expect(new Date(low.slaDueAt).getTime() - new Date(low.slaStartedAt).getTime()).toBe(72 * H);
  });

  it("validasi input", async () => {
    const bad = async (body: Record<string, unknown>) => {
      const res = await post(admin, "/api/tickets", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      return ((await j(res)) as { issues: { path: string }[] }).issues.map((i) => i.path);
    };
    expect(await bad({ category: "internet_mati", subject: "ab" })).toContain("subject");
    expect(await bad({ category: "tidak_ada", subject: "Subjek valid" })).toContain("category");
    expect(await bad({ category: "lainnya", subject: "Subjek valid", priority: "kritis" })).toContain("priority");
    expect(await bad({ category: "lainnya", subject: "Subjek valid", channel: "alarm" })).toContain("channel");
    expect(await bad({ category: "lainnya", subject: "Subjek valid", customerId: "x" })).toContain("customerId");
    expect(await bad({ category: "lainnya", subject: "x".repeat(161) })).toContain("subject");
  });

  it("pelanggan dengan satu layanan: layanan tertaut otomatis; banyak layanan: harus dipilih; layanan harus milik pelanggan", async () => {
    const one = await makeCustomer(1);
    const t1 = await createTicket(admin, { customerId: one.customerId, notifyCustomer: false });
    expect(t1.subscriptionId).toBe(one.subscriptionIds[0]);
    expect(t1.customer.code).toBe("TSTTK-01");

    const many = await makeCustomer(2, { subscriptions: 2 });
    const t2 = await createTicket(admin, { customerId: many.customerId, notifyCustomer: false });
    expect(t2.subscriptionId).toBeNull();
    const t3 = await createTicket(admin, { subscriptionId: many.subscriptionIds[1], notifyCustomer: false });
    expect(t3.customerId).toBe(many.customerId);

    const res = await post(admin, "/api/tickets", {
      category: "lainnya",
      subject: "Layanan bukan miliknya",
      customerId: one.customerId,
      subscriptionId: many.subscriptionIds[0],
    });
    expect(res.status).toBe(400);
    expect((await post(admin, "/api/tickets", { category: "lainnya", subject: "Pelanggan tidak ada", customerId: UNKNOWN_ID })).status).toBe(400);
  });

  it("penanggung jawab harus pegawai aktif ber-role penangan tiket", async () => {
    const ok = await createTicket(admin, { assigneeStaffId: kasirStaff, subject: "Ditugaskan ke kasir", notifyCustomer: false });
    expect(ok.assignee.name).toBe("Uji Tiket Kasir");
    expect((await post(admin, "/api/tickets", { category: "lainnya", subject: "Ke teknisi", assigneeStaffId: techAStaff })).status).toBe(400);
    expect((await post(admin, "/api/tickets", { category: "lainnya", subject: "Ke acak", assigneeStaffId: UNKNOWN_ID })).status).toBe(400);
  });

  it("nomor tiket unik & berurutan saat dibuat bersamaan", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => createTicket(i % 2 ? admin : noc, { subject: `Uji paralel ${i}`, notifyCustomer: false })));
    const seqs = results.map((r) => Number(r.code.split("-")[2])).sort((a, b) => a - b);
    expect(new Set(seqs).size).toBe(8);
    expect(seqs[7]! - seqs[0]!).toBe(7); // berurutan, tidak ada nomor loncat
    const [counter] = await db.select().from(counters).where(eq(counters.key, `ticket:${ticketYymm()}`));
    expect(counter!.value).toBeGreaterThanOrEqual(seqs[7]!);
  });

  it("gagal validasi tidak memakai nomor dan tidak meninggalkan tiket", async () => {
    const [before] = await db.select().from(counters).where(eq(counters.key, `ticket:${ticketYymm()}`));
    const count = (await db.select().from(tickets)).length;
    const res = await post(admin, "/api/tickets", { category: "lainnya", subject: "Gagal di dalam transaksi", assigneeStaffId: techAStaff });
    expect(res.status).toBe(400);
    const [after] = await db.select().from(counters).where(eq(counters.key, `ticket:${ticketYymm()}`));
    expect(after!.value).toBe(before!.value);
    expect((await db.select().from(tickets)).length).toBe(count);
  });
});

describe("tiket: pesan WhatsApp setelah commit", () => {
  it("TIKET_DIBUAT diantrekan manual (kirim otomatis mati) dengan teks berisi nomor tiket", async () => {
    const c = await makeCustomer(3);
    const t = await createTicket(admin, { customerId: c.customerId, category: "lambat" });
    expect(t.notify.ok).toBe(true);
    expect(t.notify.waMeLink).toContain("wa.me/62812000");
    const msgs = await messagesOf(t.id, "TIKET_DIBUAT");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.status).toBe("manual_pending");
    expect(msgs[0]!.channel).toBe("manual");
    expect(msgs[0]!.body).toContain(t.code);
    expect(msgs[0]!.body).toContain("Internet lambat");
    expect(msgs[0]!.body).toContain("Pelanggan Contoh Tiket 3");
    expect(msgs[0]!.body).not.toMatch(/\{\{/);
    expect(t.messages).toHaveLength(1);
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "message.create"), eq(auditLogs.entityId, msgs[0]!.id)));
    expect(audits).toHaveLength(1);
  });

  it("notifyCustomer=false atau tanpa pelanggan: tidak ada pesan", async () => {
    const c = await makeCustomer(4);
    const quiet = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    expect(quiet.notify).toBeNull();
    expect(await messagesOf(quiet.id)).toHaveLength(0);
    const anon = await createTicket(admin, { subject: "Penelepon belum dikenal" });
    expect(anon.notify).toBeNull();
    expect(await messagesOf(anon.id)).toHaveLength(0);
  });

  it("pelanggan tanpa nomor WhatsApp: tiket tetap dibuat, pesan gagal sebagai peringatan (bukan rollback)", async () => {
    const c = await makeCustomer(5, { phone: null });
    const t = await createTicket(admin, { customerId: c.customerId });
    expect(t.notify.ok).toBe(false);
    expect(t.notify.error).toMatch(/nomor WhatsApp/);
    expect(await messagesOf(t.id)).toHaveLength(0);
    expect((await db.select().from(tickets).where(eq(tickets.id, t.id))).length).toBe(1);
  });

  it("TIKET_SELESAI saat selesai; ganda dicegah; selesai lagi setelah dibuka ulang membuat pesan baru", async () => {
    const c = await makeCustomer(6);
    const t = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    const done = await j(post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Catatan internal rahasia", customerNote: "Kabel dropcore diganti" }));
    expect(done.status).toBe("resolved");
    expect(done.resolution).toBe("Catatan internal rahasia");
    expect(done.notify.ok).toBe(true);
    const msgs = await messagesOf(t.id, "TIKET_SELESAI");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.body).toContain("Kabel dropcore diganti");
    expect(msgs[0]!.body).not.toContain("Catatan internal rahasia");
    expect(msgs[0]!.body).toContain(t.code);

    // panggilan ulang dengan data yang sama tidak menggandakan pesan
    const again = await notifyTicket("resolved", t.id, { userId: ownerUserId, label: "uji" });
    expect(again.ok).toBe(true);
    expect(await messagesOf(t.id, "TIKET_SELESAI")).toHaveLength(1);

    expect((await post(admin, `/api/tickets/${t.id}/reopen`, {})).status).toBe(200);
    await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Sudah normal lagi" });
    expect(await messagesOf(t.id, "TIKET_SELESAI")).toHaveLength(2);
  });

  it("selesai dengan notifyCustomer=false tidak membuat pesan; template nonaktif = peringatan", async () => {
    const c = await makeCustomer(7);
    const t = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    const done = await j(post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Beres", notifyCustomer: false }));
    expect(done.notify).toBeNull();
    expect(await messagesOf(t.id, "TIKET_SELESAI")).toHaveLength(0);

    const t2 = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    await db.update(messageTemplates).set({ active: false }).where(eq(messageTemplates.key, "TIKET_SELESAI"));
    try {
      const r = await j(post(admin, `/api/tickets/${t2.id}/status`, { status: "resolved", note: "Beres" }));
      expect(r.status).toBe("resolved");
      expect(r.notify.ok).toBe(false);
      expect(r.notify.error).toMatch(/nonaktif/);
    } finally {
      await db.update(messageTemplates).set({ active: true }).where(eq(messageTemplates.key, "TIKET_SELESAI"));
    }
  });
});

describe("tiket: status, penugasan, komentar", () => {
  it("transisi tidak sah ditolak (409) dan catatan wajib untuk selesai/batal (409)", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    expect((await post(admin, `/api/tickets/${t.id}/status`, { status: "closed" })).status).toBe(409);
    expect((await post(admin, `/api/tickets/${t.id}/status`, { status: "open" })).status).toBe(409);
    expect((await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved" })).status).toBe(409);
    expect((await post(admin, `/api/tickets/${t.id}/status`, { status: "cancelled", note: "  " })).status).toBe(409);
    expect((await post(admin, `/api/tickets/${t.id}/status`, { status: "tidak_ada" })).status).toBe(400);
    expect((await post(admin, `/api/tickets/${t.id}/reopen`, {})).status).toBe(409); // belum selesai
  });

  it("alur lengkap: diproses -> menunggu pelanggan -> selesai -> ditutup; final tidak bisa diubah", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    expect(t.firstResponseAt).toBeNull();
    const p = await j(post(admin, `/api/tickets/${t.id}/status`, { status: "in_progress" }));
    expect(p.status).toBe("in_progress");
    expect(p.firstResponseAt).not.toBeNull();
    expect((await j(post(noc, `/api/tickets/${t.id}/status`, { status: "waiting_customer", note: "Menunggu konfirmasi" }))).status).toBe("waiting_customer");
    expect((await j(post(kasir, `/api/tickets/${t.id}/status`, { status: "in_progress" }))).status).toBe("in_progress");
    const r = await j(post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Router direstart" }));
    expect(r.status).toBe("resolved");
    expect(r.resolvedAt).not.toBeNull();
    expect(r.resolution).toBe("Router direstart");
    expect(r.actions.update).toBe(false);
    expect(r.actions.reopen).toBe(true);
    const c = await j(post(admin, `/api/tickets/${t.id}/status`, { status: "closed" }));
    expect(c.status).toBe("closed");
    expect(c.closedAt).not.toBeNull();
    expect((await post(admin, `/api/tickets/${t.id}/status`, { status: "in_progress" })).status).toBe(409);
    expect(c.events.filter((e: any) => e.kind === "status").map((e: any) => e.toStatus)).toEqual(["in_progress", "waiting_customer", "in_progress", "resolved", "closed"]);
  });

  it("dibatalkan: alasan tersimpan, tidak bisa diubah/dikomentari/dibuka lagi", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    const x = await j(post(admin, `/api/tickets/${t.id}/status`, { status: "cancelled", note: "Tiket ganda" }));
    expect(x.status).toBe("cancelled");
    expect(x.cancelReason).toBe("Tiket ganda");
    expect(x.sla.tone).toBe("none");
    expect((await post(admin, `/api/tickets/${t.id}/comments`, { body: "Masih bisa?" })).status).toBe(409);
    expect((await patch(admin, `/api/tickets/${t.id}`, { subject: "Subjek baru" })).status).toBe(409);
    expect((await post(admin, `/api/tickets/${t.id}/reopen`, {})).status).toBe(409);
  });

  it("buka lagi dalam 7 hari: SLA dihitung ulang; lewat 7 hari ditolak", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Selesai" });
    // mundurkan: selesai 3 hari lalu -> masih boleh
    await db.update(tickets).set({ resolvedAt: new Date(Date.now() - 3 * 24 * H) }).where(eq(tickets.id, t.id));
    const re = await j(post(admin, `/api/tickets/${t.id}/reopen`, { note: "Gangguan muncul lagi" }));
    expect(re.status).toBe("open");
    expect(re.resolvedAt).toBeNull();
    expect(re.resolution).toBeNull();
    expect(new Date(re.slaStartedAt).getTime()).toBeGreaterThan(new Date(t.slaStartedAt).getTime());
    expect(new Date(re.slaDueAt).getTime() - new Date(re.slaStartedAt).getTime()).toBe(24 * H);
    expect(re.events.at(-1).body).toContain("Gangguan muncul lagi");

    await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Selesai lagi" });
    await db.update(tickets).set({ resolvedAt: new Date(Date.now() - 8 * 24 * H) }).where(eq(tickets.id, t.id));
    const late = await post(admin, `/api/tickets/${t.id}/reopen`, {});
    expect(late.status).toBe(409);
    expect((await j(late)).error).toMatch(/7 hari/);
    expect((await j(admin(`/api/tickets/${t.id}`))).actions.reopen).toBe(false);
  });

  it("ubah tiket; ganti prioritas menghitung ulang SLA dari awal SLA", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    const u = await j(patch(admin, `/api/tickets/${t.id}`, { priority: "high", subject: "Subjek diperbarui", category: "putus_putus" }));
    expect(u.subject).toBe("Subjek diperbarui");
    expect(u.category).toBe("putus_putus");
    expect(new Date(u.slaDueAt).getTime() - new Date(t.slaStartedAt).getTime()).toBe(8 * H);
    expect(u.events.at(-1).kind).toBe("update");
    expect((await patch(admin, `/api/tickets/${t.id}`, {})).status).toBe(400);
    expect((await patch(admin, `/api/tickets/${t.id}`, { priority: "mendesak" })).status).toBe(400);
    // tanpa perubahan nyata: tidak ada event baru
    const same = await j(patch(admin, `/api/tickets/${t.id}`, { priority: "high" }));
    expect(same.events).toHaveLength(u.events.length);
  });

  it("penugasan: tugaskan, lepas, role tidak valid ditolak; tanggapan pertama terisi", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    const a = await j(put(admin, `/api/tickets/${t.id}/assignee`, { assigneeStaffId: adminStaff }));
    expect(a.assignee.name).toBe("Uji Tiket Admin");
    expect(a.firstResponseAt).not.toBeNull();
    expect(a.events.at(-1).kind).toBe("assignment");
    expect((await put(admin, `/api/tickets/${t.id}/assignee`, { assigneeStaffId: techAStaff })).status).toBe(400);
    const off = await j(put(admin, `/api/tickets/${t.id}/assignee`, { assigneeStaffId: null }));
    expect(off.assignee).toBeNull();
    expect((await put(admin, `/api/tickets/${t.id}/assignee`, {})).status).toBe(400);
    expect((await put(techA, `/api/tickets/${t.id}/assignee`, { assigneeStaffId: null })).status).toBe(403);
  });

  it("komentar internal / untuk pelanggan; teknisi & sales tidak boleh", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    const c1 = await j(post(admin, `/api/tickets/${t.id}/comments`, { body: "Sudah dihubungi lewat telepon" }));
    expect(c1.events.at(-1)).toMatchObject({ kind: "comment", visibility: "internal", body: "Sudah dihubungi lewat telepon", actorName: "Uji Tiket Admin" });
    expect(c1.firstResponseAt).not.toBeNull();
    const c2 = await j(post(noc, `/api/tickets/${t.id}/comments`, { body: "Lampu LOS merah", visibility: "customer" }));
    expect(c2.events.at(-1)).toMatchObject({ visibility: "customer" });
    expect((await post(admin, `/api/tickets/${t.id}/comments`, { body: "   " })).status).toBe(400);
    expect((await post(admin, `/api/tickets/${t.id}/comments`, { body: "x", visibility: "publik" })).status).toBe(400);
    expect((await post(techA, `/api/tickets/${t.id}/comments`, { body: "x" })).status).toBe(403);
    expect((await post(sales, `/api/tickets/${t.id}/comments`, { body: "x" })).status).toBe(403);
    expect(c2.status).toBe("open"); // komentar tidak mengubah status
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "ticket"), eq(auditLogs.entityId, t.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["ticket.comment", "ticket.comment", "ticket.create"]);
  });
});

describe("tiket: daftar, papan, ringkasan, SLA terlambat", () => {
  it("filter status/prioritas/kategori/pelanggan/penanggung jawab/pencarian", async () => {
    const c = await makeCustomer(8);
    const a = await createTicket(admin, {
      customerId: c.customerId,
      subject: "Uji filter alfa",
      priority: "high",
      category: "tagihan",
      assigneeStaffId: adminStaff,
      notifyCustomer: false,
    });
    const b = await createTicket(admin, { customerId: c.customerId, subject: "Uji filter beta", priority: "low", category: "lainnya", notifyCustomer: false });
    await post(admin, `/api/tickets/${b.id}/status`, { status: "in_progress" });

    const byCustomer = await j(admin(`/api/tickets?customerId=${c.customerId}`));
    expect(byCustomer.total).toBe(2);
    expect(byCustomer.counts.open).toBe(1);
    expect(byCustomer.counts.in_progress).toBe(1);
    const codes = async (qs: string) => (await j(admin(`/api/tickets?${qs}`))).items.map((i: any) => i.code);
    expect(await codes(`customerId=${c.customerId}&status=in_progress`)).toEqual([b.code]);
    expect(await codes(`customerId=${c.customerId}&priority=high`)).toEqual([a.code]);
    expect((await j(admin(`/api/tickets?customerId=${c.customerId}&category=tagihan,lainnya`))).total).toBe(2);
    expect(await codes(`customerId=${c.customerId}&assigneeId=${adminStaff}`)).toEqual([a.code]);
    expect(await codes(`customerId=${c.customerId}&unassigned=1`)).toEqual([b.code]);
    expect(await codes(`q=${a.code}`)).toEqual([a.code]);
    expect(await codes("q=filter%20beta")).toEqual([b.code]);
    expect((await j(admin("/api/tickets?q=Tiket%208"))).total).toBe(2); // nama pelanggan
    expect((await j(admin("/api/tickets?q=%25"))).total).toBe(0); // karakter LIKE tidak jadi wildcard
    expect((await admin("/api/tickets?status=salah")).status).toBe(400);
    expect((await admin("/api/tickets?page=0")).status).toBe(400);
    expect(await codes("mine=1&q=filter")).toEqual([a.code]); // hanya tiket yang ditugaskan ke akun ini
    expect(byCustomer.items[0]).toHaveProperty("sla");
    expect(byCustomer.items[0]).not.toHaveProperty("description");
  });

  it("terlambat: filter breached, badge, summary & papan", async () => {
    const t = await createTicket(admin, { subject: "Uji terlambat", priority: "urgent", notifyCustomer: false });
    const fresh = await createTicket(admin, { subject: "Uji belum terlambat", priority: "low", notifyCustomer: false });
    await db.update(tickets).set({ slaDueAt: new Date(Date.now() - 2 * H) }).where(eq(tickets.id, t.id));

    const late = await j(admin("/api/tickets?breached=1&q=Uji%20terlambat"));
    expect(late.items.map((i: any) => i.code)).toEqual([t.code]);
    expect(late.items[0].slaBreached).toBe(true);
    expect(late.items[0].sla).toMatchObject({ tone: "breach" });
    expect(late.items[0].sla.label).toMatch(/^Terlambat 2 j/);
    expect((await j(admin("/api/tickets?breached=0&q=Uji%20terlambat"))).total).toBe(0);
    expect((await j(admin("/api/tickets?breached=1&q=belum%20terlambat"))).total).toBe(0);
    expect(fresh.slaBreached).toBe(false);

    const summary = await j(admin("/api/tickets/summary"));
    expect(summary.breached).toBeGreaterThanOrEqual(1);
    expect(summary.open).toBeGreaterThanOrEqual(summary.breached);
    expect(summary.unassigned).toBeGreaterThanOrEqual(1);

    // selesai setelah batas SLA tetap tercatat terlambat, tetapi tidak dihitung di lencana "terlambat"
    await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Selesai" });
    const after = await j(admin(`/api/tickets/${t.id}`));
    expect(after.slaBreached).toBe(true);
    expect(after.sla.label).toBe("Selesai terlambat");
    expect((await j(admin("/api/tickets?breached=1&q=Uji%20terlambat"))).total).toBe(1);
    const summary2 = await j(admin("/api/tickets/summary"));
    expect(summary2.breached).toBe(summary.breached - 1);

    const board = await j(admin("/api/tickets/board?q=Uji%20terlambat"));
    expect(board.columns.map((c: any) => c.status)).toEqual(["open", "in_progress", "waiting_customer", "resolved", "closed", "cancelled"]);
    expect(board.columns.find((c: any) => c.status === "resolved").items.map((i: any) => i.code)).toEqual([t.code]);
    expect(board.columns.find((c: any) => c.status === "open").total).toBe(0);
    const only = await j(admin("/api/tickets/board?status=open,resolved&q=Uji%20terlambat"));
    expect(only.columns.map((c: any) => c.status)).toEqual(["open", "resolved"]);
  });

  it("urut SLA: tiket berjalan paling mendesak lebih dulu", async () => {
    const x = await createTicket(admin, { subject: "Uji urut sla A", priority: "low", notifyCustomer: false });
    const y = await createTicket(admin, { subject: "Uji urut sla B", priority: "urgent", notifyCustomer: false });
    const res = await j(admin("/api/tickets?sort=sla&q=Uji%20urut%20sla"));
    expect(res.items.map((i: any) => i.code)).toEqual([y.code, x.code]);
    expect((await admin("/api/tickets?sort=acak")).status).toBe(400);
  });

  it("opsi form: daftar penangan & jam SLA", async () => {
    const o = await j(admin("/api/tickets/options"));
    expect(o.slaHours).toEqual(DEFAULT_SLA_HOURS);
    const names = o.handlers.map((h: any) => h.name);
    expect(names).toContain("Uji Tiket Admin");
    expect(names).not.toContain("Teknisi Contoh Tiket A");
    // Daftar teknisi untuk dialog "Buat WO gangguan" (id + nama saja), juga untuk kasir yang tidak punya /work-orders/options
    expect(o.technicians.map((t: any) => t.name)).toContain("Teknisi Contoh Tiket A");
    expect(o.technicians.map((t: any) => t.name)).not.toContain("Uji Tiket Admin");
    const asKasir = await j(kasir("/api/tickets/options"));
    expect(asKasir.technicians).toEqual(o.technicians);
    for (const t of asKasir.technicians) expect(Object.keys(t).sort()).toEqual(["id", "name"]);
    expect((await kasir("/api/work-orders/options")).status).toBe(403);
  });
});

describe("tiket: pengaturan helpdesk (SLA)", () => {
  it("hanya owner/super admin; urutan jam harus makin longgar; berlaku untuk tiket baru", async () => {
    expect((await put(admin, "/api/settings/helpdesk", { slaHours: DEFAULT_SLA_HOURS })).status).toBe(403);
    const bad = await put(owner, "/api/settings/helpdesk", { slaHours: { urgent: 10, high: 8, normal: 24, low: 72 } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const zero = await put(owner, "/api/settings/helpdesk", { slaHours: { urgent: 0, high: 8, normal: 24, low: 72 } });
    expect(zero.status).toBeGreaterThanOrEqual(400);
    const ok = await put(owner, "/api/settings/helpdesk", { slaHours: { urgent: 2, high: 6, normal: 12, low: 48 } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    try {
      const t = await createTicket(admin, { priority: "normal", notifyCustomer: false });
      expect(new Date(t.slaDueAt).getTime() - new Date(t.slaStartedAt).getTime()).toBe(12 * H);
      const u = await createTicket(admin, { priority: "urgent", notifyCustomer: false });
      expect(new Date(u.slaDueAt).getTime() - new Date(u.slaStartedAt).getTime()).toBe(2 * H);
      expect((await j(admin("/api/tickets/options"))).slaHours.urgent).toBe(2);
    } finally {
      await db.delete(settings).where(eq(settings.key, "helpdesk"));
    }
    const back = await createTicket(admin, { priority: "high", notifyCustomer: false });
    expect(new Date(back.slaDueAt).getTime() - new Date(back.slaStartedAt).getTime()).toBe(8 * H);
  });
});

describe("tiket: WO gangguan", () => {
  it("membuat WO gangguan (sumber tiket), menautkan, tiket jadi Diproses; WO kedua ditolak selama WO pertama berjalan", async () => {
    const c = await makeCustomer(9);
    const t = await createTicket(admin, { customerId: c.customerId, subject: "Uji pembuatan WO", description: "Lampu LOS merah", notifyCustomer: false });
    expect(t.actions.createWorkOrder).toBe(true);

    const r = await post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [techAStaff], notes: "Bawa konektor cadangan" });
    expect(r.status, await r.clone().text()).toBe(201);
    const d = await j(r);
    expect(d.workOrder.code).toMatch(/^WO-GGN-/);
    expect(d.workOrderId).toBe(d.workOrder.id);
    expect(d.status).toBe("in_progress");
    expect(d.workOrder.status).toBe("assigned");
    expect(d.actions.createWorkOrder).toBe(false);
    expect(d.events.filter((e: any) => e.kind === "work_order").map((e: any) => e.workOrderCode)).toEqual([d.workOrder.code]);

    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, d.workOrder.id));
    expect(wo!.type).toBe("gangguan");
    expect(wo!.subscriptionId).toBe(c.subscriptionIds[0]);
    expect(wo!.payload).toMatchObject({ source: "ticket", sourceRef: t.code });
    expect(String(wo!.payload.complaint)).toContain("Uji pembuatan WO");
    expect(wo!.title).toContain(t.code);
    expect(wo!.createdBy).not.toBeNull();

    const dup = await post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [] });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toContain(d.workOrder.code);

    // WO dibatalkan -> boleh membuat WO baru
    expect((await post(admin, `/api/work-orders/${d.workOrder.id}/cancel`, { reason: "Salah teknisi" })).status).toBe(200);
    const again = await post(noc, `/api/tickets/${t.id}/work-order`, { technicianIds: [techBStaff] });
    expect(again.status, await again.clone().text()).toBe(201);
    const second = await j(again);
    expect(second.workOrder.id).not.toBe(d.workOrder.id);
    expect(second.status).toBe("in_progress");
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "ticket.work_order"), eq(auditLogs.entityId, t.id)));
    expect(audits).toHaveLength(2);
  });

  it("kasir membuat WO gangguan dari tiket dan memilih teknisi, tanpa akses ke menu Work Order (keputusan owner #90)", async () => {
    const c = await makeCustomer(31);
    const t = await createTicket(admin, { customerId: c.customerId, subject: "Uji WO oleh kasir", notifyCustomer: false });
    expect((await j(kasir(`/api/tickets/${t.id}`))).actions.createWorkOrder).toBe(true);
    // Teknisi tanpa akun login dibuat khusus supaya tiket teknisi A/B di tes lain tidak berubah
    const [tech] = await db.insert(staff).values({ name: "Teknisi Contoh Tiket C" }).returning();
    await db.insert(staffRoles).values({ staffId: tech!.id, role: "teknisi" });
    const r = await post(kasir, `/api/tickets/${t.id}/work-order`, { technicianIds: [tech!.id] });
    expect(r.status, await r.clone().text()).toBe(201);
    const d = await j(r);
    expect(d.workOrder.code).toMatch(/^WO-GGN-/);
    expect(d.status).toBe("in_progress");
    expect(d.actions.createWorkOrder).toBe(false);
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, d.workOrder.id));
    expect(wo!.type).toBe("gangguan");
    expect(wo!.createdBy).toBe(kasirUserId);
    // Kasir tetap tanpa menu Work Order: daftar, detail, dan pembuatan langsung ditolak
    expect((await kasir("/api/work-orders")).status).toBe(403);
    expect((await kasir(`/api/work-orders/${d.workOrder.id}`)).status).toBeGreaterThanOrEqual(403);
    expect((await post(kasir, "/api/work-orders", { type: "gangguan", subscriptionId: c.subscriptionIds[0], technicianIds: [] })).status).toBe(403);
    // Pegawai yang bukan teknisi tetap ditolak untuk kasir juga
    const other = await makeCustomer(32);
    const t2 = await createTicket(admin, { customerId: other.customerId, notifyCustomer: false });
    expect((await post(kasir, `/api/tickets/${t2.id}/work-order`, { technicianIds: [adminStaff] })).status).toBe(400);
  });

  it("syarat: layanan tertaut, tiket berjalan, hak membuat WO (teknisi dan sales tidak), teknisi valid", async () => {
    const anon = await createTicket(admin, { subject: "Tanpa pelanggan" });
    const noSub = await post(admin, `/api/tickets/${anon.id}/work-order`, {});
    expect(noSub.status).toBe(400);
    expect((await j(noSub)).error).toMatch(/layanan/);

    const c = await makeCustomer(10);
    const t = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    expect((await post(techA, `/api/tickets/${t.id}/work-order`, {})).status).toBe(403);
    expect((await post(sales, `/api/tickets/${t.id}/work-order`, {})).status).toBe(403);
    expect((await post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [adminStaff] })).status).toBe(400); // bukan teknisi
    expect((await post(admin, `/api/tickets/${t.id}/work-order`, { scheduledDate: "besok" })).status).toBe(400);
    expect((await j(kasir(`/api/tickets/${t.id}`))).actions.createWorkOrder).toBe(true);
    expect((await j(noc(`/api/tickets/${t.id}`))).actions.createWorkOrder).toBe(true);

    await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Selesai tanpa WO", notifyCustomer: false });
    expect((await post(admin, `/api/tickets/${t.id}/work-order`, {})).status).toBe(409);
    // tidak ada WO yang tersisa dari percobaan gagal
    expect((await db.select().from(workOrders).where(eq(workOrders.customerId, c.customerId))).length).toBe(0);
  });

  it("teknisi hanya membaca tiket yang terhubung ke WO miliknya", async () => {
    const c = await makeCustomer(11);
    const t = await createTicket(admin, { customerId: c.customerId, subject: "Uji akses teknisi", notifyCustomer: false });
    expect((await techA(`/api/tickets/${t.id}`)).status).toBe(404); // belum ada WO
    await post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [techAStaff] });

    const seen = await j(techA(`/api/tickets/${t.id}`));
    expect(seen.code).toBe(t.code);
    expect(seen.actions).toEqual({ update: false, assign: false, comment: false, transitions: [], reopen: false, createWorkOrder: false });
    expect(seen.canViewAttachments).toBe(false);
    expect((await techB(`/api/tickets/${t.id}`)).status).toBe(404);

    const list = await j(techA("/api/tickets"));
    expect(list.items.map((i: any) => i.code)).toEqual([t.code]);
    expect((await j(techB("/api/tickets"))).items.map((i: any) => i.code)).not.toContain(t.code);
    expect((await j(techA("/api/tickets/board"))).columns.flatMap((col: any) => col.items).map((i: any) => i.code)).toEqual([t.code]);
    expect((await j(techA("/api/tickets/summary"))).open).toBe(1);
        for (const [method, path, body] of [
      ["POST", `/api/tickets/${t.id}/status`, { status: "resolved", note: "x" }],
      ["PATCH", `/api/tickets/${t.id}`, { subject: "Diubah teknisi" }],
      ["POST", `/api/tickets/${t.id}/reopen`, {}],
    ] as const) {
      expect((await techA(path, { method, body })).status, path).toBe(403);
    }
  });

  it("teknisi tidak menerima komentar internal, catatan status, pesan WhatsApp, maupun hasil internal", async () => {
    const c = await makeCustomer(15);
    const t = await createTicket(admin, { customerId: c.customerId, subject: "Uji data teknisi" });
    await post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [techAStaff] });
    await post(admin, `/api/tickets/${t.id}/comments`, { body: "Pelanggan menunggak, rahasia internal", visibility: "internal" });
    await post(admin, `/api/tickets/${t.id}/comments`, { body: "Silakan hubungi pelanggan", visibility: "customer" });
    await post(admin, `/api/tickets/${t.id}/status`, { status: "resolved", note: "Diganti gratis atas izin owner", notifyCustomer: false });

    const adminView = await j(admin(`/api/tickets/${t.id}`));
    expect(adminView.messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(adminView.events)).toContain("rahasia internal");

    const seen = await j(techA(`/api/tickets/${t.id}`));
    expect(seen.messages).toEqual([]);
    expect(seen.resolution).toBeNull();
    const dump = JSON.stringify(seen);
    expect(dump).not.toContain("rahasia internal");
    expect(dump).not.toContain("izin owner");
    expect(dump).toContain("Silakan hubungi pelanggan");
  });
});

describe("tiket: resolveTicketForWorkOrder", () => {
  const actor = () => ({ userId: ownerUserId, label: "Uji Owner" });

  it("menyelesaikan tiket yang tertaut ke WO (event + audit), mengabaikan tiket yang sudah selesai/dibatalkan", async () => {
    const c = await makeCustomer(12);
    const t = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    const created = await j(post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [techAStaff] }));
    const woId = created.workOrder.id as string;

    const result = await db.transaction((tx) => resolveTicketForWorkOrder(tx, woId, actor(), { note: "WO tervalidasi" }));
    expect(result.resolved.map((r) => r.id)).toEqual([t.id]);
    const detail = await j(admin(`/api/tickets/${t.id}`));
    expect(detail.status).toBe("resolved");
    expect(detail.resolution).toBe("WO tervalidasi");
    expect(detail.resolvedAt).not.toBeNull();
    expect(detail.events.map((e: any) => `${e.kind}:${e.toStatus ?? ""}`)).toContain("status:resolved");
    expect(detail.events.at(-1)).toMatchObject({ kind: "work_order", workOrderCode: created.workOrder.code, actorName: "Uji Tiket Owner" });
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "ticket.status"), eq(auditLogs.entityId, t.id)));
    expect(audits.at(-1)!.actorLabel).toBe("Uji Owner");

    // dipanggil lagi: tidak ada tiket berjalan -> tidak berbuat apa-apa
    const again = await db.transaction((tx) => resolveTicketForWorkOrder(tx, woId, actor()));
    expect(again.resolved).toEqual([]);
    expect((await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id))).filter((e) => e.toStatus === "resolved")).toHaveLength(1);

    // WO tanpa tiket
    const none = await db.transaction((tx) => resolveTicketForWorkOrder(tx, UNKNOWN_ID, actor()));
    expect(none.resolved).toEqual([]);
  });

  it("catatan bawaan dipakai bila tidak diberikan; rollback transaksi membatalkan penyelesaian", async () => {
    const c = await makeCustomer(13);
    const t = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    const created = await j(post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [techAStaff] }));
    const woId = created.workOrder.id as string;

    await expect(
      db.transaction(async (tx) => {
        const r = await resolveTicketForWorkOrder(tx, woId, actor());
        expect(r.resolved).toHaveLength(1);
        throw new Error("rollback uji");
      }),
    ).rejects.toThrow("rollback uji");
    expect((await j(admin(`/api/tickets/${t.id}`))).status).toBe("in_progress");

    const ok = await db.transaction((tx) => resolveTicketForWorkOrder(tx, woId, actor()));
    expect(ok.resolved[0]!.resolution).toMatch(/Work order gangguan selesai/);
  });

  it("tiket menunggu pelanggan juga diselesaikan; pesan TIKET_SELESAI diantrekan setelah commit lewat notifyTicket", async () => {
    const c = await makeCustomer(14);
    const t = await createTicket(admin, { customerId: c.customerId, notifyCustomer: false });
    const created = await j(post(admin, `/api/tickets/${t.id}/work-order`, { technicianIds: [techAStaff] }));
    await post(admin, `/api/tickets/${t.id}/status`, { status: "waiting_customer" });
    const result = await db.transaction((tx) => resolveTicketForWorkOrder(tx, created.workOrder.id, actor(), { note: "Kabel diganti" }));
    expect(result.resolved).toHaveLength(1);
    expect(await messagesOf(t.id, "TIKET_SELESAI")).toHaveLength(0); // pemanggil mengantrekan setelah commit
    const sent = await notifyTicket("resolved", t.id, actor());
    expect(sent.ok).toBe(true);
    const msgs = await messagesOf(t.id, "TIKET_SELESAI");
    expect(msgs).toHaveLength(1);
    // catatan internal tidak bocor ke pelanggan
    expect(msgs[0]!.body).not.toContain("Kabel diganti");
    expect(msgs[0]!.body).toContain("Sudah ditangani");
  });
});

describe("tiket: lampiran", () => {
  it("role penangan boleh melihat lampiran tiket; teknisi & sales tidak", async () => {
    const t = await createTicket(admin, { notifyCustomer: false });
    expect((await admin(`/api/attachments?ownerType=ticket&ownerId=${t.id}`)).status).toBe(200);
    expect((await kasir(`/api/attachments?ownerType=ticket&ownerId=${t.id}`)).status).toBe(200);
    expect((await techA(`/api/attachments?ownerType=ticket&ownerId=${t.id}`)).status).toBe(403);
    expect((await sales(`/api/attachments?ownerType=ticket&ownerId=${t.id}`)).status).toBe(403);
    expect((await j(admin(`/api/tickets/${t.id}`))).canViewAttachments).toBe(true);
  });
});
