/**
 * Uji API work order & konversi lead -> PSB terhadap database uji `<db>_test`.
 * Data fiktif: email *@test.local, area "TSTWO"/"TSTWQ"/"TSTWR", PON 1.11.x, koordinat sekitar Monas.
 * Topologi, pelanggan, lead & WO uji ditulis lewat API/DB lalu dihapus lagi di akhir supaya
 * tidak mengganggu file tes lain.
 */
import { buildOdpCode, buildRkCode, ODP_PORT_COUNT, RK_PORT_COUNT, todayLocal, woYymm } from "@omvi/core";
import { and, eq, inArray, like } from "@omvi/db";
import {
  areas,
  attachments,
  auditLogs,
  cashAccounts,
  customers,
  leads,
  messageOutbox,
  odpPorts,
  odps,
  olts,
  ontModels,
  packages,
  ponPorts,
  rkPorts,
  rks,
  settings,
  staff,
  staffRoles,
  subscriptions,
  waTargets,
  workOrderEvents,
  workOrders,
} from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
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

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const today = todayLocal();
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000099";
const CHAT_ID = "120363000000000001@g.us";
const P = { lat: -6.1712, lng: 106.8213 };

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

let owner: Client;
let admin: Client;
let noc: Client;
let kasir: Client;
let techA: Client;
let techB: Client;
let salesA: Client;
let salesB: Client;
let techAStaff = "";
let techBStaff = "";
let techCStaff = ""; // teknisi tanpa akun login
let salesAStaff = "";
let salesBStaff = "";
let oltId = "";
let areaMain = "";
let areaEmpty = ""; // punya PON, belum ada RK
let areaFull = ""; // sudah 2 RK
let rkMain = "";
let odpA: { id: string; code: string; port: (n: number) => string }; // aktif
let odpPlanned: { id: string; code: string; port: (n: number) => string }; // masih rencana
let pkg15 = "";
let pkgInactive = "";
let cashAccountId = "";
let ontModelId = "";

const madeWo: string[] = [];
const madeCustomers = new Set<string>();
const madeLeads: string[] = [];

/** Pelanggan aktif fiktif dengan layanan di port ODP tertentu. */
async function makeActiveCustomer(n: number, portNo: number): Promise<{ customerId: string; subscriptionId: string }> {
  const [cu] = await db.insert(customers).values({ code: `TSTWO-${String(n).padStart(2, "0")}`, name: `Pelanggan Contoh WO ${n}`, phone: "6281200000100" }).returning();
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: cu!.id, packageId: pkg15, status: "active", odpPortId: odpA.port(portNo), pppoeUsername: `uji-wo-${n}` })
    .returning();
  madeCustomers.add(cu!.id);
  return { customerId: cu!.id, subscriptionId: sub!.id };
}

async function buildTopology() {
  const [olt] = await db.insert(olts).values({ name: "OLT Uji WO" }).returning();
  oltId = olt!.id;
  const pons = await db
    .insert(ponPorts)
    .values([
      { oltId, shelf: 1, slot: 11, port: 5, code: "1.11.5" },
      { oltId, shelf: 1, slot: 11, port: 6, code: "1.11.6" },
      { oltId, shelf: 1, slot: 11, port: 7, code: "1.11.7" },
    ])
    .returning();
  const [a1] = await db.insert(areas).values({ name: "Zona Uji WO", shortCode: "TSTWO", ponPortId: pons[0]!.id }).returning();
  const [a2] = await db.insert(areas).values({ name: "Zona Uji WO Kosong", shortCode: "TSTWQ", ponPortId: pons[1]!.id }).returning();
  const [a3] = await db.insert(areas).values({ name: "Zona Uji WO Penuh", shortCode: "TSTWR", ponPortId: pons[2]!.id }).returning();
  areaMain = a1!.id;
  areaEmpty = a2!.id;
  areaFull = a3!.id;

  const mkRk = async (areaId: string, shortCode: string, pon: string, rkNo: number) => {
    const [rk] = await db.insert(rks).values({ areaId, rkNo, code: buildRkCode(shortCode, pon, rkNo) }).returning();
    const ports = await db.insert(rkPorts).values(range(RK_PORT_COUNT).map((portNo) => ({ rkId: rk!.id, portNo }))).returning();
    return { id: rk!.id, code: rk!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
  };
  const rk = await mkRk(areaMain, "TSTWO", "1.11.5", 1);
  rkMain = rk.id;
  await mkRk(areaFull, "TSTWR", "1.11.7", 1);
  await mkRk(areaFull, "TSTWR", "1.11.7", 2);

  const mkOdp = async (rkPort: number, status: "active" | "planned") => {
    const [odp] = await db.insert(odps).values({ rkPortId: rk.port(rkPort), code: buildOdpCode(rk.code, rkPort), status }).returning();
    const ports = await db.insert(odpPorts).values(range(ODP_PORT_COUNT).map((portNo) => ({ odpId: odp!.id, portNo }))).returning();
    return { id: odp!.id, code: odp!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
  };
  odpA = await mkOdp(1, "active");
  odpPlanned = await mkOdp(2, "planned");

  pkg15 = (await db.select().from(packages).where(eq(packages.name, "15 Mbps")))[0]!.id;
  const [inactive] = await db.insert(packages).values({ name: "Paket Uji WO Nonaktif", speedMbps: 5, price: 100000, mikrotikProfile: "UJI-WO-NONAKTIF", active: false }).returning();
  pkgInactive = inactive!.id;
  cashAccountId = (await db.select().from(cashAccounts).where(eq(cashAccounts.active, true)).limit(1))[0]!.id;
  ontModelId = (await db.select().from(ontModels).limit(1))[0]!.id;
}

async function cleanup() {
  const woIds = madeWo.length ? madeWo : [UNKNOWN_ID];
  await db.delete(messageOutbox).where(and(eq(messageOutbox.refType, "work_order"), inArray(messageOutbox.refId, woIds)));
  await db.delete(attachments).where(and(eq(attachments.ownerType, "work_order"), inArray(attachments.ownerId, woIds)));
  await db.delete(workOrders).where(inArray(workOrders.id, woIds));
  const custIds = [...madeCustomers];
  if (custIds.length) {
    await db.delete(subscriptions).where(inArray(subscriptions.customerId, custIds));
  }
  if (madeLeads.length) await db.delete(leads).where(inArray(leads.id, madeLeads));
  if (custIds.length) await db.delete(customers).where(inArray(customers.id, custIds));
  await db.delete(odps).where(like(odps.code, "TSTWO %"));
  await db.delete(rks).where(inArray(rks.areaId, [areaMain, areaEmpty, areaFull].filter(Boolean)));
  await db.delete(areas).where(inArray(areas.shortCode, ["TSTWO", "TSTWQ", "TSTWR"]));
  if (oltId) {
    await db.delete(ponPorts).where(eq(ponPorts.oltId, oltId));
    await db.delete(olts).where(eq(olts.id, oltId));
  }
  await db.delete(packages).where(eq(packages.name, "Paket Uji WO Nonaktif"));
  await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "technician_group"));
  await db.delete(settings).where(eq(settings.key, "work_orders"));
}

beforeAll(async () => {
  const [o, a, n, k, ta, tb, tc, sa, sb] = await Promise.all([
    makeUser("wo-owner@test.local", "Uji WO Owner", ["owner"]),
    makeUser("wo-admin@test.local", "Uji WO Admin", ["admin"]),
    makeUser("wo-noc@test.local", "Uji WO NOC", ["noc"]),
    makeUser("wo-kasir@test.local", "Uji WO Kasir", ["kasir"]),
    makeUser("wo-teknisi-a@test.local", "Teknisi Contoh A", ["teknisi"]),
    makeUser("wo-teknisi-b@test.local", "Teknisi Contoh B", ["teknisi"]),
    makeUser("wo-teknisi-c@test.local", "Teknisi Contoh C", ["teknisi"]),
    makeUser("wo-sales-a@test.local", "Sales Contoh WO A", ["sales"]),
    makeUser("wo-sales-b@test.local", "Sales Contoh WO B", ["sales"]),
  ]);
  techAStaff = ta.staffId;
  techBStaff = tb.staffId;
  techCStaff = tc.staffId;
  salesAStaff = sa.staffId;
  salesBStaff = sb.staffId;
  [owner, admin, noc, kasir, techA, techB, salesA, salesB] = await Promise.all([
    login(o.email, o.password),
    login(a.email, a.password),
    login(n.email, n.password),
    login(k.email, k.password),
    login(ta.email, ta.password),
    login(tb.email, tb.password),
    login(sa.email, sa.password),
    login(sb.email, sb.password),
  ]);
  await buildTopology();
});

afterAll(async () => {
  try {
    await cleanup();
  } finally {
    await pool.end();
  }
});

const post = (client: Client, path: string, body?: unknown) => client(path, { method: "POST", body: body ?? {} });
const patch = (client: Client, path: string, body: unknown) => client(path, { method: "PATCH", body });
const put = (client: Client, path: string, body: unknown) => client(path, { method: "PUT", body });

async function createWo(client: Client, body: Record<string, unknown>, expectStatus = 201) {
  const res = await post(client, "/api/work-orders", body);
  expect(res.status, await res.clone().text()).toBe(expectStatus);
  const data = await j(res);
  if (expectStatus === 201) madeWo.push(data.id);
  return data;
}

async function issuePaths(res: Response): Promise<string[]> {
  expect(res.status).toBe(400);
  return ((await res.json()) as { issues: { path: string }[] }).issues.map((i) => i.path);
}

/** Foto uji: baris lampiran milik WO (tanpa file fisik). */
async function addPhoto(woId: string, kind = "install_inside"): Promise<string> {
  const [row] = await db
    .insert(attachments)
    .values({ ownerType: "work_order", ownerId: woId, kind, externalUrl: "https://contoh.test/foto-uji" })
    .returning();
  return row!.id;
}

// ---------------------------------------------------------------------------

describe("work order: akses dasar", () => {
  it("wajib login; kasir tidak punya akses; sales tanpa lead melihat daftar kosong", async () => {
    expect((await app.request("/api/work-orders")).status).toBe(401);
    expect((await kasir("/api/work-orders")).status).toBe(403);
    expect((await kasir("/api/work-orders/board")).status).toBe(403);
    expect((await kasir("/api/work-orders/options")).status).toBe(403);
    const list = await j(salesA("/api/work-orders"));
    expect(list.total).toBe(0);
    expect(list.items).toEqual([]);
  });

  it("opsi form: teknisi aktif, model ONT, akun kas, barang", async () => {
    const opts = await j(admin("/api/work-orders/options"));
    const names = opts.technicians.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(["Teknisi Contoh A", "Teknisi Contoh B", "Teknisi Contoh C"]));
    expect(names).not.toContain("Sales Contoh WO A");
    expect(opts.ontModels.length).toBeGreaterThan(0);
    expect(opts.cashAccounts.length).toBeGreaterThan(0);
    expect(Array.isArray(opts.items)).toBe(true);
    expect((await techA("/api/work-orders/options")).status).toBe(200);
    expect((await salesA("/api/work-orders/options")).status).toBe(403);
  });
});

describe("work order: pembangunan RK", () => {
  let rk1: string;
  let rk2: string;

  it("hanya admin (dan owner) membuat WO RK; noc & teknisi ditolak", async () => {
    const body = { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 1 } };
    expect((await post(noc, "/api/work-orders", body)).status).toBe(403);
    expect((await post(techA, "/api/work-orders", body)).status).toBe(403);
    expect((await post(kasir, "/api/work-orders", body)).status).toBe(403);
    expect((await post(salesA, "/api/work-orders", body)).status).toBe(403);
  });

  it("buat draft: nomor WO per jenis & bulan, kode RK rencana, event + audit", async () => {
    const wo = await createWo(admin, {
      type: "build_rk",
      payload: {
        areaId: areaEmpty,
        rkNo: 1,
        plannedLocation: P,
        placement: "Tiang listrik sebelah pos ronda",
        cableType: "2 Core Jeltube",
        distanceM: 120,
      },
      notes: "Catatan contoh",
    });
    rk1 = wo.id;
    expect(wo.code).toMatch(new RegExp(`^WO-RK-${woYymm()}-\\d{4}$`));
    expect(wo).toMatchObject({
      type: "build_rk",
      status: "draft",
      priority: "normal",
      areaId: areaEmpty,
      title: "Bangun RK TSTWQ 1.11.6.1",
      assignees: [],
      dispatch: null,
    });
    expect(wo.payload).toMatchObject({ plannedCode: "TSTWQ 1.11.6.1", rkNo: 1, placement: "Tiang listrik sebelah pos ronda" });
    expect(wo.topology).toMatchObject({ areaName: "Zona Uji WO Kosong" });
    expect(wo.events).toHaveLength(1);
    expect(wo.events[0]).toMatchObject({ fromStatus: null, toStatus: "draft", actorName: "Uji WO Admin" });
    expect(wo.actions).toMatchObject({ update: true, assign: true, start: false, cancel: true, validate: false });

    const log = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "work_order"), eq(auditLogs.entityId, rk1)));
    expect(log.map((l) => l.action)).toEqual(["work_order.create"]);
  });

  it("nomor urut naik per jenis; RK yang sama tidak boleh direncanakan dua kali", async () => {
    const dup = await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 1 } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toContain("sudah direncanakan");

    const wo2 = await createWo(admin, { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 2 }, priority: "high" });
    rk2 = wo2.id;
    const seq = (code: string) => Number(code.split("-")[3]);
    const first = (await j(admin(`/api/work-orders/${rk1}`))).code;
    expect(seq(wo2.code)).toBe(seq(first) + 1);
    expect(wo2.priority).toBe("high");
  });

  it("aturan topologi: maks. 2 RK per area, RK ada, PON wajib, nomor RK 1..2", async () => {
    const full = await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaFull, rkNo: 1 } });
    expect(full.status).toBe(409);
    const exists = await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaMain, rkNo: 1 } });
    expect(exists.status).toBe(409);
    expect((await j(exists)).error).toContain("sudah ada");
    expect((await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: UNKNOWN_ID, rkNo: 1 } })).status).toBe(400);

    const bad = await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaMain, rkNo: 3 } });
    expect(await issuePaths(bad)).toContain("payload.rkNo");
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "build_rk", payload: {} }))).toEqual(
      expect.arrayContaining(["payload.areaId", "payload.rkNo"]),
    );
  });

  it("validasi umum: jenis tak dikenal, tanggal, koordinat luar negeri, teknisi bukan ber-role teknisi", async () => {
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "lain", payload: {} }))).toContain("type");
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 1 }, scheduledDate: "15-12-2026" }))).toContain("scheduledDate");
    const abroad = await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 1, plannedLocation: { lat: 40.7, lng: -74 } } });
    expect(await issuePaths(abroad)).toContain("payload.plannedLocation");
    const notTech = await post(admin, "/api/work-orders", { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 1 }, technicianIds: [salesAStaff] });
    expect(notTech.status).toBe(400);
    expect((await j(notTech)).error).toContain("Teknisi");
    // tidak ada WO tersimpan dari percobaan gagal di atas
    expect(await db.select().from(workOrders).where(eq(workOrders.areaId, areaEmpty))).toHaveLength(2);
  });

  it("ubah selama draft: judul, jadwal, payload; isian identitas tidak boleh berubah", async () => {
    const res = await patch(admin, `/api/work-orders/${rk1}`, {
      title: "Bangun RK baru",
      scheduledDate: today,
      payload: { areaId: areaEmpty, rkNo: 1, placement: "Dipindah ke tiang sebelah" },
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const data = await j(res);
    expect(data).toMatchObject({ title: "Bangun RK baru", scheduledDate: today });
    expect(data.payload).toMatchObject({ placement: "Dipindah ke tiang sebelah", plannedCode: "TSTWQ 1.11.6.1" });

    const identity = await patch(admin, `/api/work-orders/${rk1}`, { payload: { areaId: areaEmpty, rkNo: 2 } });
    expect(identity.status).toBe(409);
    expect((await j(identity)).error).toContain("tidak bisa diubah");
    expect((await patch(admin, `/api/work-orders/${rk1}`, {})).status).toBe(400);
    expect((await patch(noc, `/api/work-orders/${rk1}`, { title: "x" })).status).toBe(403);
    expect((await patch(techA, `/api/work-orders/${rk1}`, { title: "x" })).status).toBe(404);
  });

  it("tugaskan: wajib teknisi; draft -> ditugaskan; grup belum diatur = peringatan, bukan error", async () => {
    // Lepas semua teknisi dari draft: tetap draft
    const none = await j(put(admin, `/api/work-orders/${rk1}/assignees`, { technicianIds: [] }));
    expect(none.status).toBe("draft");
    expect((await put(admin, `/api/work-orders/${rk1}/assignees`, { technicianIds: [salesAStaff] })).status).toBe(400);
    expect((await put(techA, `/api/work-orders/${rk1}/assignees`, { technicianIds: [techAStaff] })).status).toBe(404);
    expect((await put(noc, `/api/work-orders/${rk1}/assignees`, { technicianIds: [techAStaff] })).status).toBe(403);

    const res = await put(admin, `/api/work-orders/${rk1}/assignees`, { technicianIds: [techAStaff, techCStaff], leadTechnicianId: techCStaff });
    expect(res.status, await res.clone().text()).toBe(200);
    const wo = await j(res);
    expect(wo.status).toBe("assigned");
    expect(wo.assignees.map((a: { name: string; isLead: boolean }) => [a.name, a.isLead])).toEqual([
      ["Teknisi Contoh C", true],
      ["Teknisi Contoh A", false],
    ]);
    expect(wo.dispatch.ok).toBe(false);
    expect(wo.dispatch.error).toContain("Chat ID");
    const notes = wo.events.map((e: { note: string | null }) => e.note ?? "");
    expect(notes.some((n: string) => n.startsWith("Ditugaskan ke"))).toBe(true);
    expect(notes.some((n: string) => n.startsWith("Gagal kirim ke grup teknisi"))).toBe(true);
    expect(wo.messages).toHaveLength(0);
  });

  it("kirim ulang ke grup: butuh grup teknisi aktif; pesan memuat data WO; mode kirim mengikuti template", async () => {
    const fail = await post(admin, `/api/work-orders/${rk1}/dispatch`);
    expect(fail.status).toBe(400);
    expect((await j(fail)).error).toContain("Chat ID");

    await db.update(waTargets).set({ chatId: CHAT_ID }).where(eq(waTargets.key, "technician_group"));
    const res = await post(admin, `/api/work-orders/${rk1}/dispatch`);
    expect(res.status, await res.clone().text()).toBe(200);
    const wo = await j(res);
    expect(wo.dispatch.ok).toBe(true);
    expect(wo.dispatch.text).toContain(wo.code);
    expect(wo.dispatch.text).toContain("TSTWQ 1.11.6.1");
    expect(wo.dispatch.text).not.toContain("{{");
    expect(wo.messages).toHaveLength(1);
    expect(wo.messages[0]).toMatchObject({ toChatId: CHAT_ID, refType: "work_order", refId: rk1, templateKey: "WO_RK" });
    expect(["held", "queued", "manual_pending"]).toContain(wo.messages[0].status);

    expect((await post(noc, `/api/work-orders/${rk1}/dispatch`)).status).toBe(403);
    expect((await post(techA, `/api/work-orders/${rk1}/dispatch`)).status).toBe(403);
    expect((await post(admin, `/api/work-orders/${rk2}/dispatch`)).status).toBe(409); // masih draft
  });

  it("teknisi hanya melihat WO yang ditugaskan kepadanya", async () => {
    const mine = await j(techA("/api/work-orders?mine=1"));
    expect(mine.items.map((i: { id: string }) => i.id)).toEqual([rk1]);
    expect((await j(techA("/api/work-orders"))).total).toBe(1);
    expect((await j(techB("/api/work-orders"))).total).toBe(0);
    expect((await techA(`/api/work-orders/${rk1}`)).status).toBe(200);
    expect((await techB(`/api/work-orders/${rk1}`)).status).toBe(404);
    expect((await techA(`/api/work-orders/${rk2}`)).status).toBe(404);
    expect((await post(techB, `/api/work-orders/${rk1}/start`)).status).toBe(404);
    expect((await patch(techB, `/api/work-orders/${rk1}/submission`, { submission: {} })).status).toBe(404);
    // teknisi tidak bisa menugaskan atau membatalkan
    expect((await post(techA, `/api/work-orders/${rk1}/cancel`, { reason: "x" })).status).toBe(403);
    expect((await j(techA(`/api/work-orders/${rk1}`))).actions).toMatchObject({ start: true, cancel: false, assign: false, update: false });
    const board = await j(techA("/api/work-orders/board"));
    expect(board.columns.flatMap((c: { items: unknown[] }) => c.items)).toHaveLength(1);
  });

  it("alur teknisi: mulai -> simpan hasil sebagian -> kirim (harus lengkap)", async () => {
    // belum mulai: hasil tidak bisa diisi
    const early = await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { cableType: "x" } });
    expect(early.status).toBe(409);
    expect((await j(early)).error).toContain("Mulai kerjakan");
    expect((await post(techA, `/api/work-orders/${rk1}/submit`, {})).status).toBe(409);

    const started = await post(techA, `/api/work-orders/${rk1}/start`);
    expect(started.status).toBe(200);
    expect((await j(started)).status).toBe("in_progress");
    expect((await post(techA, `/api/work-orders/${rk1}/start`)).status).toBe(409);
    // admin tidak bisa mengubah data WO lagi setelah dikerjakan
    expect((await patch(admin, `/api/work-orders/${rk1}`, { title: "x" })).status).toBe(409);

    // nilai tidak valid ditolak
    expect(await issuePaths(await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { inputPowerDbm: -80 } }))).toContain("submission.inputPowerDbm");
    expect(await issuePaths(await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { inputPowerDbm: 25 } }))).toContain("submission.inputPowerDbm");
    expect(await issuePaths(await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { outputPowerDbm: [1, 2, 3, 4, 5, 6, 7, 8, 9] } }))).toContain("submission.outputPowerDbm");
    // foto harus lampiran milik WO ini
    const foreignPhoto = await addPhoto(rk2);
    const wrong = await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { photoInsideIds: [foreignPhoto] } });
    expect(wrong.status).toBe(400);
    expect((await j(wrong)).error).toContain("Foto");
    expect((await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { personInChargeStaffId: UNKNOWN_ID } })).status).toBe(400);
    expect((await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { materials: [{ itemId: UNKNOWN_ID, qty: 2 }] } })).status).toBe(400);

    // simpan sebagian lalu kirim: daftar kekurangan disebut
    const inside = await addPhoto(rk1, "install_inside");
    const far = await addPhoto(rk1, "install_far");
    const part = await patch(techA, `/api/work-orders/${rk1}/submission`, {
      submission: { installLocation: P, cableType: "2 Core Jeltube", cableLengthM: 85.5, photoInsideIds: [inside] },
    });
    expect(part.status, await part.clone().text()).toBe(200);
    const partial = await j(part);
    expect(partial.missing).toEqual(expect.arrayContaining(["Foto tampak jauh", "Redaman input (dBm)"]));
    expect(partial.checklist.find((c: { key: string }) => c.key === "cableLengthM").done).toBe(true);

    const incomplete = await post(techA, `/api/work-orders/${rk1}/submit`, {});
    expect(incomplete.status).toBe(400);
    expect((await j(incomplete)).error).toContain("Data belum lengkap");
    expect((await j(admin(`/api/work-orders/${rk1}`))).status).toBe("in_progress");

    // lengkapi dan kirim dalam satu permintaan
    const done = await post(techA, `/api/work-orders/${rk1}/submit`, {
      submission: {
        photoFarIds: [far],
        inputPowerDbm: -3.5,
        outputPowerDbm: [-12, -12.5, -13, -13.2, -13.4, -13.6, -13.8, -14],
        personInChargeStaffId: techAStaff,
        materials: [],
      },
    });
    expect(done.status, await done.clone().text()).toBe(200);
    const submitted = await j(done);
    expect(submitted).toMatchObject({ status: "submitted", missing: [] });
    expect(submitted.submittedAt).toBeTruthy();
    expect(submitted.submission).toMatchObject({ cableLengthM: 85.5, inputPowerDbm: -3.5 });
    // hasil yang sudah dikirim tidak bisa diubah teknisi
    expect((await patch(techA, `/api/work-orders/${rk1}/submission`, { submission: { cableType: "x" } })).status).toBe(409);
    // validasi hanya untuk super admin/owner (admin & teknisi ditolak; alur lengkapnya diuji di work-order-validation.test.ts)
    expect((await post(admin, `/api/work-orders/${rk1}/validate`)).status).toBe(403);
    expect((await post(techA, `/api/work-orders/${rk1}/validate`)).status).toBe(403);
    expect(submitted.actions).toMatchObject({ return: false, validate: false });
    expect((await j(admin(`/api/work-orders/${rk1}`))).actions).toMatchObject({ return: true, cancel: true, validate: false });
  });

  it("kembalikan untuk revisi: catatan wajib, hanya admin; lalu kirim ulang", async () => {
    expect((await post(techA, `/api/work-orders/${rk1}/return`, { note: "ulang" })).status).toBe(403);
    expect(await issuePaths(await post(admin, `/api/work-orders/${rk1}/return`, { note: "  " }))).toContain("note");
    const back = await post(admin, `/api/work-orders/${rk1}/return`, { note: "Foto tampak jauh buram" });
    expect(back.status, await back.clone().text()).toBe(200);
    const wo = await j(back);
    expect(wo.status).toBe("in_progress");
    expect(wo.submittedAt).toBeNull();
    expect(wo.events.at(-1)).toMatchObject({ fromStatus: "submitted", toStatus: "in_progress", note: expect.stringContaining("Foto tampak jauh buram") });
    expect((await post(admin, `/api/work-orders/${rk1}/return`, { note: "lagi" })).status).toBe(409);

    const again = await post(techA, `/api/work-orders/${rk1}/submit`, {});
    expect(again.status, await again.clone().text()).toBe(200);
    expect((await j(again)).status).toBe("submitted");
  });

  it("batalkan: alasan wajib; status final tidak bisa diubah; timeline & audit lengkap", async () => {
    expect(await issuePaths(await post(admin, `/api/work-orders/${rk1}/cancel`, {}))).toContain("reason");
    expect((await post(noc, `/api/work-orders/${rk1}/cancel`, { reason: "x" })).status).toBe(403);
    const res = await post(admin, `/api/work-orders/${rk1}/cancel`, { reason: "Lokasi diganti" });
    expect(res.status, await res.clone().text()).toBe(200);
    const wo = await j(res);
    expect(wo).toMatchObject({ status: "cancelled", cancelReason: "Lokasi diganti" });
    expect(wo.actions).toMatchObject({ update: false, assign: false, cancel: false, dispatch: false, start: false });
    // pesan grup yang belum terkirim ikut dibatalkan
    expect(wo.messages.every((m: { status: string }) => m.status === "cancelled")).toBe(true);

    for (const path of ["start", "submit", "cancel", "dispatch"]) {
      expect((await post(admin, `/api/work-orders/${rk1}/${path}`, { reason: "lagi" })).status, path).toBe(409);
    }
    expect((await put(admin, `/api/work-orders/${rk1}/assignees`, { technicianIds: [techAStaff] })).status).toBe(409);
    expect((await patch(admin, `/api/work-orders/${rk1}`, { title: "x" })).status).toBe(409);

    const statuses = wo.events.map((e: { toStatus: string }) => e.toStatus);
    expect(statuses[0]).toBe("draft");
    expect(statuses.at(-1)).toBe("cancelled");
    expect(statuses).toContain("submitted");
    const events = await db.select().from(workOrderEvents).where(eq(workOrderEvents.workOrderId, rk1));
    expect(events.length).toBe(wo.events.length);
    const log = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "work_order"), eq(auditLogs.entityId, rk1)));
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["work_order.create", "work_order.assign", "work_order.start", "work_order.submission", "work_order.submit", "work_order.return", "work_order.cancel"]));
  });

  it("RK yang dibatalkan boleh direncanakan lagi", async () => {
    const again = await createWo(admin, { type: "build_rk", payload: { areaId: areaEmpty, rkNo: 1 } });
    expect(again.status).toBe("draft");
    expect(rk2).toBeTruthy();
  });
});

describe("work order: pembangunan ODP", () => {
  it("cek port RK: terpakai, rencana ganda, tidak ada, ODP induk", async () => {
    const used = await post(admin, "/api/work-orders", { type: "build_odp", payload: { rkId: rkMain, rkPort: 1 } });
    expect(used.status).toBe(409);
    expect((await j(used)).error).toContain("sudah mencatu");
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "build_odp", payload: { rkId: rkMain, rkPort: 9 } }))).toContain("payload.rkPort");
    expect((await post(admin, "/api/work-orders", { type: "build_odp", payload: { rkId: UNKNOWN_ID, rkPort: 3 } })).status).toBe(400);
    expect((await post(admin, "/api/work-orders", { type: "build_odp", payload: { rkId: rkMain, rkPort: 3, parentOdpId: UNKNOWN_ID } })).status).toBe(400);

    const wo = await createWo(admin, {
      type: "build_odp",
      payload: { rkId: rkMain, rkPort: 3, parentOdpId: odpA.id, plannedLocation: P },
      technicianIds: [techBStaff],
    });
    expect(wo).toMatchObject({ status: "assigned", rkId: rkMain, areaId: areaMain, title: "Bangun ODP TSTWO 1.11.5.1.3" });
    expect(wo.payload).toMatchObject({ plannedCode: "TSTWO 1.11.5.1.3", rkCode: "TSTWO 1.11.5.1" });
    expect(wo.code).toMatch(new RegExp(`^WO-ODP-${woYymm()}-\\d{4}$`));
    expect(wo.dispatch.ok).toBe(true);
    expect(wo.dispatch.text).toContain("TSTWO 1.11.5.1.3");
    expect(wo.messages[0].templateKey).toBe("WO_ODP");

    const dup = await post(admin, "/api/work-orders", { type: "build_odp", payload: { rkId: rkMain, rkPort: 3 } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toContain("sudah direncanakan");

    // submission ODP terusan
    expect((await post(techB, `/api/work-orders/${wo.id}/start`)).status).toBe(200);
    const sub = await patch(techB, `/api/work-orders/${wo.id}/submission`, { submission: { parentOdpId: odpA.id, parentOdpPortNo: 8, cableLengthM: 40 } });
    expect(sub.status, await sub.clone().text()).toBe(200);
    expect((await j(sub)).submission).toMatchObject({ parentOdpPortNo: 8 });
    expect(await issuePaths(await patch(techB, `/api/work-orders/${wo.id}/submission`, { submission: { parentOdpPortNo: 9 } }))).toContain("submission.parentOdpPortNo");
  });
});

describe("work order: jenis berbasis pelanggan", () => {
  let gangguan: string;
  const c1 = {} as { customerId: string; subscriptionId: string };
  const c2 = {} as { customerId: string; subscriptionId: string };

  beforeAll(async () => {
    Object.assign(c1, await makeActiveCustomer(1, 1));
    Object.assign(c2, await makeActiveCustomer(2, 2));
  });

  it("noc boleh membuat & mengelola WO gangguan saja", async () => {
    const wo = await createWo(noc, { type: "gangguan", payload: { subscriptionId: c1.subscriptionId, complaint: "Internet mati sejak pagi", source: "alarm", sourceRef: "ALM-0001" } });
    gangguan = wo.id;
    expect(wo.code).toMatch(new RegExp(`^WO-GGN-${woYymm()}-\\d{4}$`));
    expect(wo).toMatchObject({ status: "draft", customerId: c1.customerId, subscriptionId: c1.subscriptionId });
    expect(wo.title).toContain("Pelanggan Contoh WO 1");
    expect(wo.customer).toMatchObject({ code: "TSTWO-01" });
    expect(wo.subscription).toMatchObject({ status: "active", odpCode: odpA.code, portNo: 1 });
    expect((await post(noc, "/api/work-orders", { type: "dismantle", payload: { subscriptionId: c1.subscriptionId } })).status).toBe(403);

    const assigned = await put(noc, `/api/work-orders/${gangguan}/assignees`, { technicianIds: [techAStaff] });
    expect(assigned.status).toBe(200);
    const body = await j(assigned);
    expect(body.status).toBe("assigned");
    expect(body.dispatch.ok).toBe(true);
    expect(body.messages[0].templateKey).toBe("WO_UMUM");
    expect(body.dispatch.text).toContain("GANGGUAN");
    expect(body.dispatch.text).toContain("Internet mati sejak pagi");
    expect((await post(noc, `/api/work-orders/${gangguan}/cancel`, { reason: "salah laporan" })).status).toBe(200);
  });

  it("validasi payload gangguan & rujukan layanan", async () => {
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "gangguan", payload: { subscriptionId: c1.subscriptionId } }))).toContain("payload.complaint");
    expect((await post(admin, "/api/work-orders", { type: "gangguan", payload: { subscriptionId: UNKNOWN_ID, complaint: "x" } })).status).toBe(404);
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "gangguan", payload: { subscriptionId: "bukan-uuid", complaint: "x" } }))).toContain("payload.subscriptionId");
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "gangguan", payload: { subscriptionId: c1.subscriptionId, complaint: "x", source: "email" } }))).toContain("payload.source");
  });

  it("hasil gangguan: checklist, redaman wajar, kirim lengkap", async () => {
    const wo = await createWo(admin, { type: "gangguan", payload: { subscriptionId: c2.subscriptionId, complaint: "Lambat" }, technicianIds: [techAStaff] });
    expect((await post(techA, `/api/work-orders/${wo.id}/start`)).status).toBe(200);
    expect(await issuePaths(await patch(techA, `/api/work-orders/${wo.id}/submission`, { submission: { causeCategory: "tidak_ada" } }))).toContain("submission.causeCategory");
    const photo = await addPhoto(wo.id, "after");
    const res = await post(techA, `/api/work-orders/${wo.id}/submit`, { submission: { causeCategory: "connector", actionTaken: "Ganti konektor", photoIds: [photo], powerAfterDbm: -19.5 } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await j(res)).status).toBe("submitted");
  });

  it("cabut layanan: hasil butuh status ONT dikembalikan (+ SN bila dikembalikan)", async () => {
    const wo = await createWo(admin, { type: "dismantle", payload: { subscriptionId: c2.subscriptionId, reason: "Pindah kota" }, technicianIds: [techAStaff] });
    expect((await post(techA, `/api/work-orders/${wo.id}/start`)).status).toBe(200);
    const photo = await addPhoto(wo.id, "after");
    const missing = await post(techA, `/api/work-orders/${wo.id}/submit`, { submission: { ontReturned: true, photoIds: [photo] } });
    expect(missing.status).toBe(400);
    expect((await j(missing)).error).toContain("SN ONT");
    expect(await issuePaths(await patch(techA, `/api/work-orders/${wo.id}/submission`, { submission: { ontSn: "abc" } }))).toContain("submission.ontSn");
    const ok = await post(techA, `/api/work-orders/${wo.id}/submit`, { submission: { ontReturned: true, photoIds: [photo], ontSn: "ZTEG00000001" } });
    expect(ok.status, await ok.clone().text()).toBe(200);
  });

  it("ganti perangkat & pindah alamat: cek rujukan", async () => {
    const swap = await createWo(admin, { type: "device_swap", payload: { subscriptionId: c1.subscriptionId, oldOnuSn: "ZTEG00000002", reason: "ONT sering restart" } });
    expect(swap.code).toMatch(new RegExp(`^WO-SWP-${woYymm()}-\\d{4}$`));
    expect(swap.payload.oldOnuSn).toBe("ZTEG00000002");
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "device_swap", payload: { subscriptionId: c1.subscriptionId, oldOnuSn: "SALAH" } }))).toContain("payload.oldOnuSn");

    const samePort = await post(admin, "/api/work-orders", { type: "relocate", payload: { subscriptionId: c1.subscriptionId, newLocation: P, newOdpPortId: odpA.port(1) } });
    expect(samePort.status).toBe(400);
    const taken = await post(admin, "/api/work-orders", { type: "relocate", payload: { subscriptionId: c1.subscriptionId, newLocation: P, newOdpPortId: odpA.port(2) } });
    expect(taken.status).toBe(409);
    const planned = await post(admin, "/api/work-orders", { type: "relocate", payload: { subscriptionId: c1.subscriptionId, newLocation: P, newOdpPortId: odpPlanned.port(1) } });
    expect(planned.status).toBe(400);
    const move = await createWo(admin, { type: "relocate", payload: { subscriptionId: c1.subscriptionId, newLocation: P, newAddress: "Jl. Baru No. 2", newOdpPortId: odpA.port(5) } });
    expect(move.code).toMatch(new RegExp(`^WO-PND-${woYymm()}-\\d{4}$`));
    expect(move.payload).toMatchObject({ newOdpCode: odpA.code, newPortNo: 5 });
    const dup = await post(admin, "/api/work-orders", { type: "relocate", payload: { subscriptionId: c2.subscriptionId, newLocation: P, newOdpPortId: odpA.port(5) } });
    expect(dup.status).toBe(409);
  });

  it("buka area: area opsional, nama calon wajib", async () => {
    const wo = await createWo(admin, { type: "open_area", payload: { proposedName: "Perumahan Contoh Baru", location: P, description: "Survei awal" } });
    expect(wo.code).toMatch(new RegExp(`^WO-AREA-${woYymm()}-\\d{4}$`));
    expect(wo.title).toBe("Buka area Perumahan Contoh Baru");
    expect(await issuePaths(await post(admin, "/api/work-orders", { type: "open_area", payload: {} }))).toContain("payload.proposedName");
  });

  it("layanan yang sudah berhenti ditolak", async () => {
    const { subscriptionId } = await makeActiveCustomer(3, 3);
    await db.update(subscriptions).set({ status: "terminated" }).where(eq(subscriptions.id, subscriptionId));
    const res = await post(admin, "/api/work-orders", { type: "gangguan", payload: { subscriptionId, complaint: "x" } });
    expect(res.status).toBe(409);
  });
});

describe("work order: daftar, filter & papan", () => {
  it("filter jenis, status, teknisi, area, pencarian & rentang tanggal", async () => {
    const all = await j(admin("/api/work-orders?pageSize=100"));
    expect(all.total).toBeGreaterThan(5);
    expect(Object.keys(all.counts).sort()).toEqual(["assigned", "cancelled", "closed", "draft", "in_progress", "submitted", "validated"]);

    const rk = await j(admin("/api/work-orders?type=build_rk"));
    expect(rk.items.every((i: { type: string }) => i.type === "build_rk")).toBe(true);
    const two = await j(admin("/api/work-orders?type=build_rk,build_odp&status=cancelled,draft,assigned"));
    expect(two.items.every((i: { type: string }) => ["build_rk", "build_odp"].includes(i.type))).toBe(true);
    expect(await issuePaths(await admin("/api/work-orders?type=lain"))).toContain("type.0");

    const byTech = await j(admin(`/api/work-orders?assigneeId=${techBStaff}`));
    expect(byTech.items.length).toBeGreaterThan(0);
    expect(byTech.items.every((i: { assignees: { staffId: string }[] }) => i.assignees.some((a) => a.staffId === techBStaff))).toBe(true);

    const byArea = await j(admin(`/api/work-orders?areaId=${areaEmpty}`));
    expect(byArea.items.every((i: { areaId: string }) => i.areaId === areaEmpty)).toBe(true);

    const search = await j(admin("/api/work-orders?q=Contoh%20WO%201"));
    expect(search.items.length).toBeGreaterThan(0);
    expect(search.items.every((i: { customerName: string | null; title: string }) => `${i.customerName} ${i.title}`.includes("Contoh WO 1"))).toBe(true);
    expect((await j(admin("/api/work-orders?q=%25"))).total).toBe(0);

    const todayCreated = await j(admin(`/api/work-orders?from=${today}&to=${today}`));
    expect(todayCreated.total).toBe(all.total);
    expect((await j(admin("/api/work-orders?from=2020-01-01&to=2020-01-31"))).total).toBe(0);
    expect(await issuePaths(await admin("/api/work-orders?from=2026-12-31&to=2026-01-01"))).toContain("to");

    const scheduled = await j(admin(`/api/work-orders?dateField=scheduled&from=${today}&to=${today}`));
    expect(scheduled.items.every((i: { scheduledDate: string }) => i.scheduledDate === today)).toBe(true);

    const page = await j(admin("/api/work-orders?pageSize=2&page=2"));
    expect(page.items).toHaveLength(2);
    expect(page).toMatchObject({ page: 2, pageSize: 2 });
  });

  it("papan kanban: kolom per status dengan total", async () => {
    const board = await j(admin("/api/work-orders/board"));
    expect(board.columns.map((c: { status: string }) => c.status)).toEqual(["draft", "assigned", "in_progress", "submitted", "validated", "closed", "cancelled"]);
    const all = await j(admin("/api/work-orders?pageSize=100"));
    for (const col of board.columns) {
      expect(col.total).toBe(all.counts[col.status]);
      expect(col.items.length).toBe(Math.min(col.total, board.limit));
    }
    const only = await j(admin("/api/work-orders/board?status=draft&type=build_rk"));
    expect(only.columns).toHaveLength(1);
  });

  it("detail: ID tidak valid / tidak ada", async () => {
    expect((await admin("/api/work-orders/bukan-uuid")).status).toBe(400);
    expect((await admin(`/api/work-orders/${UNKNOWN_ID}`)).status).toBe(404);
  });
});

describe("konversi lead -> PSB", () => {
  const leadIds = {} as Record<"satu" | "dua" | "tiga" | "empat" | "lima", string>;
  const convertBody = (portNo: number, extra: Record<string, unknown> = {}) => ({
    odpPortId: odpA.port(portNo),
    packageId: pkg15,
    technicianIds: [techAStaff],
    scheduledDate: today,
    notes: "Bawa kabel drop 100 m",
    ...extra,
  });
  let psbWo = "";
  let psbCustomer = "";
  let psbSubscription = "";

  async function newLead(client: Client, name: string, extra: Record<string, unknown> = {}) {
    const res = await post(client, "/api/leads", { name, phone: "0812-0000-0200", address: "Jl. Contoh No. 9", location: P, ...extra });
    expect(res.status, await res.clone().text()).toBe(201);
    const lead = await j(res);
    madeLeads.push(lead.id);
    return lead.id as string;
  }

  beforeAll(async () => {
    leadIds.satu = await newLead(salesA, "Calon Uji WO Satu", { requestedInstallDate: "2026-12-30" });
    leadIds.dua = await newLead(salesB, "Calon Uji WO Dua");
    leadIds.tiga = await newLead(admin, "Calon Uji WO Tiga");
    leadIds.empat = await newLead(admin, "Calon Uji WO Empat");
    leadIds.lima = await newLead(admin, "Calon Uji WO Lima");
  });

  it("hanya admin yang boleh mengonversi; validasi input", async () => {
    const path = `/api/leads/${leadIds.satu}/convert`;
    for (const client of [salesA, noc, kasir, techA]) expect((await post(client, path, convertBody(3))).status).toBe(403);
    expect(await issuePaths(await post(admin, path, {}))).toEqual(expect.arrayContaining(["odpPortId", "packageId", "technicianIds", "scheduledDate"]));
    expect(await issuePaths(await post(admin, path, convertBody(3, { technicianIds: [] })))).toContain("technicianIds");
    expect(await issuePaths(await post(admin, path, convertBody(3, { scheduledDate: "besok" })))).toContain("scheduledDate");
    expect((await post(admin, `/api/leads/${UNKNOWN_ID}/convert`, convertBody(3))).status).toBe(404);
    // sales lain tidak bisa menyentuh lead orang lain (dan bukan admin)
    expect((await post(salesB, path, convertBody(3))).status).toBe(403);
  });

  it("gagal di tengah transaksi = batal semua (port terpakai, paket nonaktif, teknisi salah, ODP belum aktif)", async () => {
    const before = {
      customers: (await db.select().from(customers)).length,
      subs: (await db.select().from(subscriptions)).length,
      wos: (await db.select().from(workOrders)).length,
    };
    const path = `/api/leads/${leadIds.satu}/convert`;

    const taken = await post(admin, path, convertBody(1)); // port 1 dipakai pelanggan WO 1
    expect(taken.status).toBe(409);
    expect((await j(taken)).error).toContain("sudah dipakai");
    const inactive = await post(admin, path, convertBody(4, { packageId: pkgInactive }));
    expect(inactive.status).toBe(400);
    const badTech = await post(admin, path, convertBody(4, { technicianIds: [salesAStaff] }));
    expect(badTech.status).toBe(400);
    const planned = await post(admin, path, convertBody(4, { odpPortId: odpPlanned.port(1) }));
    expect(planned.status).toBe(400);
    expect((await post(admin, path, convertBody(4, { odpPortId: UNKNOWN_ID }))).status).toBe(404);

    expect({
      customers: (await db.select().from(customers)).length,
      subs: (await db.select().from(subscriptions)).length,
      wos: (await db.select().from(workOrders)).length,
    }).toEqual(before);
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadIds.satu));
    expect(lead).toMatchObject({ status: "new", convertedCustomerId: null });
  });

  it("konversi berhasil: pelanggan + layanan menunggu pasang + WO PSB ditugaskan + lead converted", async () => {
    // detail lead sebelum konversi
    const before = await j(admin(`/api/leads/${leadIds.satu}`));
    expect(before).toMatchObject({ canConvert: true, workOrders: [] });
    expect((await j(salesA(`/api/leads/${leadIds.satu}`))).canConvert).toBe(false);

    const res = await post(admin, `/api/leads/${leadIds.satu}/convert`, convertBody(4));
    expect(res.status, await res.clone().text()).toBe(201);
    const data = await j(res);
    psbWo = data.workOrder.id;
    psbCustomer = data.customer.id;
    psbSubscription = data.subscription.id;
    madeWo.push(psbWo);
    madeCustomers.add(psbCustomer);

    expect(data.customer.name).toBe("Calon Uji WO Satu");
    expect(data.customer.code).toMatch(/^\d{6,8}$/);
    expect(data.subscription).toMatchObject({ status: "pending_install" });
    expect(data.workOrder).toMatchObject({ status: "assigned", code: expect.stringMatching(new RegExp(`^WO-PSB-${woYymm()}-\\d{4}$`)) });
    expect(data.lead).toMatchObject({ status: "converted", convertedCustomerId: psbCustomer });
    expect(data.dispatch.ok).toBe(true);
    expect(data.dispatch.text).toContain("Calon Uji WO Satu");
  });

  it("hasil konversi tersimpan konsisten di DB, timeline & audit", async () => {
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, psbSubscription));
    expect(sub).toMatchObject({ customerId: psbCustomer, status: "pending_install", odpPortId: odpA.port(4), packageId: pkg15 });
    const [cu] = await db.select().from(customers).where(eq(customers.id, psbCustomer));
    expect(cu).toMatchObject({ phone: "6281200000200", closingByStaffId: salesAStaff });

    const wo = await j(admin(`/api/work-orders/${psbWo}`));
    expect(wo).toMatchObject({ type: "psb", status: "assigned", leadId: leadIds.satu, customerId: psbCustomer, subscriptionId: psbSubscription, scheduledDate: today, notes: "Bawa kabel drop 100 m" });
    expect(wo.payload).toMatchObject({ subscriptionId: psbSubscription, requestedDate: "2026-12-30" });
    expect(wo.lead).toMatchObject({ id: leadIds.satu, status: "converted" });
    expect(wo.customer.name).toBe("Calon Uji WO Satu");
    expect(wo.subscription).toMatchObject({ status: "pending_install", odpCode: odpA.code, portNo: 4 });
    expect(wo.assignees.map((a: { staffId: string }) => a.staffId)).toEqual([techAStaff]);
    expect(wo.events.map((e: { toStatus: string }) => e.toStatus)).toEqual(expect.arrayContaining(["draft", "assigned"]));
    expect(wo.events[0].note).toContain("Calon Uji WO Satu");

    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "lead"), eq(auditLogs.entityId, leadIds.satu)));
    expect(logs.map((l) => l.action)).toContain("lead.convert");
    const custLog = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "customer"), eq(auditLogs.entityId, psbCustomer)));
    expect(custLog.map((l) => l.action)).toContain("customer.create");

    const lead = await j(admin(`/api/leads/${leadIds.satu}`));
    expect(lead).toMatchObject({ status: "converted", canConvert: false });
    expect(lead.workOrders.map((w: { id: string }) => w.id)).toEqual([psbWo]);
  });

  it("lead yang sudah dikonversi & port yang sudah dipesan tidak bisa dipakai lagi", async () => {
    const again = await post(admin, `/api/leads/${leadIds.satu}/convert`, convertBody(6));
    expect(again.status).toBe(409);
    const takenByPending = await post(admin, `/api/leads/${leadIds.dua}/convert`, convertBody(4));
    expect(takenByPending.status).toBe(409);
    expect((await db.select().from(leads).where(eq(leads.id, leadIds.dua)))[0]!.status).toBe("new");
    // lead final lain tidak bisa dikonversi
    expect((await post(admin, `/api/leads/${leadIds.lima}/status`, { status: "rejected", note: "tidak jadi" })).status).toBeLessThan(300);
    expect((await post(admin, `/api/leads/${leadIds.lima}/convert`, convertBody(6))).status).toBe(409);
  });

  it("sales melihat WO dari lead miliknya saja (baca saja)", async () => {
    const mine = await j(salesA("/api/work-orders"));
    expect(mine.items.map((i: { id: string }) => i.id)).toEqual([psbWo]);
    expect((await salesA(`/api/work-orders/${psbWo}`)).status).toBe(200);
    expect((await salesB(`/api/work-orders/${psbWo}`)).status).toBe(404);
    expect((await j(salesB("/api/work-orders"))).total).toBe(0);
    const detail = await j(salesA(`/api/work-orders/${psbWo}`));
    expect(detail.actions).toMatchObject({ update: false, assign: false, start: false, submit: false, cancel: false, dispatch: false });
    for (const path of ["start", "submit", "cancel", "dispatch"]) {
      expect((await post(salesA, `/api/work-orders/${psbWo}/${path}`, { reason: "x" })).status, path).toBe(403);
    }
    expect((await patch(salesA, `/api/work-orders/${psbWo}`, { title: "x" })).status).toBe(403);
    expect((await put(salesA, `/api/work-orders/${psbWo}/assignees`, { technicianIds: [techAStaff] })).status).toBe(403);
  });

  it("WO PSB bertahap: tahap 1 & 2 disimpan sebagian, lalu kirim final lengkap", async () => {
    expect((await post(techA, `/api/work-orders/${psbWo}/start`)).status).toBe(200);
    const s1 = await patch(techA, `/api/work-orders/${psbWo}/submission`, {
      submission: { stage1: { oltPonCode: "1/11/5", ontSn: "zteg00000011", ontModelId, onuIndex: 4 } },
    });
    expect(s1.status, await s1.clone().text()).toBe(200);
    const d1 = await j(s1);
    expect(d1.submission.stage1).toMatchObject({ oltPonCode: "1.11.5", ontSn: "ZTEG00000011", onuIndex: 4 });
    expect(d1.checklist.filter((c: { key: string; done: boolean }) => c.key.startsWith("stage1.")).every((c: { done: boolean }) => c.done)).toBe(true);

    const s2 = await patch(techA, `/api/work-orders/${psbWo}/submission`, { submission: { stage2: { onuTxDbm: 2.1, onuRxDbm: -21.4 } } });
    expect(s2.status).toBe(200);
    const d2 = await j(s2);
    expect(d2.submission.stage1.ontSn).toBe("ZTEG00000011"); // tahap 1 tetap
    expect(d2.submission.stage2).toEqual({ onuTxDbm: 2.1, onuRxDbm: -21.4 });
    expect(d2.status).toBe("in_progress");

    expect(await issuePaths(await patch(techA, `/api/work-orders/${psbWo}/submission`, { submission: { stage2: { onuRxDbm: -50 } } }))).toContain("submission.stage2.onuRxDbm");
    expect(await issuePaths(await patch(techA, `/api/work-orders/${psbWo}/submission`, { submission: { stage1: { ontSn: "123" } } }))).toContain("submission.stage1.ontSn");
    expect(await issuePaths(await patch(techA, `/api/work-orders/${psbWo}/submission`, { submission: { stage1: { onuIndex: 0 } } }))).toContain("submission.stage1.onuIndex");
    expect((await patch(techA, `/api/work-orders/${psbWo}/submission`, { submission: { stage1: { ontModelId: UNKNOWN_ID } } })).status).toBe(400);
    expect((await patch(techA, `/api/work-orders/${psbWo}/submission`, { submission: { final: { firstPayment: { amount: 150000, method: "cash", cashAccountId: UNKNOWN_ID } } } })).status).toBe(400);

    // kirim sebelum final lengkap ditolak, kekurangan disebut
    const early = await post(techA, `/api/work-orders/${psbWo}/submit`, {});
    expect(early.status).toBe(400);
    expect((await j(early)).error).toEqual(expect.stringContaining("Foto rumah"));

    const house = await addPhoto(psbWo, "house");
    const modem = await addPhoto(psbWo, "ont");
    const speed = await addPhoto(psbWo, "other");
    const done = await post(techA, `/api/work-orders/${psbWo}/submit`, {
      submission: {
        final: {
          photoHouseIds: [house],
          photoModemIds: [modem],
          photoSpeedtestIds: [speed],
          odpPortPowerDbm: -17.2,
          dropCableLengthM: 80,
          firstPayment: { amount: 150000, method: "cash", cashAccountId },
          notes: "Pemasangan lancar",
        },
        materials: [],
      },
    });
    expect(done.status, await done.clone().text()).toBe(200);
    const wo = await j(done);
    expect(wo.status).toBe("submitted");
    expect(wo.submission.final.firstPayment).toMatchObject({ amount: 150000, method: "cash" });
    expect(wo.missing).toEqual([]);
  });

  it("batalkan WO PSB: layanan dihentikan, port bebas, lead kembali dijadwalkan; konversi ulang memakai pelanggan yang sama", async () => {
    const conv = await post(admin, `/api/leads/${leadIds.tiga}/convert`, convertBody(6, { technicianIds: [techAStaff, techBStaff] }));
    expect(conv.status, await conv.clone().text()).toBe(201);
    const first = await j(conv);
    madeWo.push(first.workOrder.id);
    madeCustomers.add(first.customer.id);

    const cancelled = await post(admin, `/api/work-orders/${first.workOrder.id}/cancel`, { reason: "Pelanggan batal pasang" });
    expect(cancelled.status, await cancelled.clone().text()).toBe(200);
    const body = await j(cancelled);
    expect(body.status).toBe("cancelled");
    expect(body.effects).toEqual(expect.arrayContaining([expect.stringContaining("port ODP bebas"), expect.stringContaining("Dijadwalkan")]));

    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, first.subscription.id));
    expect(sub!.status).toBe("terminated");
    const [lead] = await db.select().from(leads).where(eq(leads.id, leadIds.tiga));
    expect(lead).toMatchObject({ status: "scheduled", convertedCustomerId: first.customer.id });
    const leadLogs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "lead"), eq(auditLogs.entityId, leadIds.tiga)));
    expect(leadLogs.map((l) => l.action)).toEqual(expect.arrayContaining(["lead.convert", "lead.status"]));
    const subLogs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "subscription"), eq(auditLogs.entityId, first.subscription.id)));
    expect(subLogs.map((l) => l.action)).toContain("subscription.status");
    // port 6 bebas lagi: tidak ada layanan hidup di sana
    const live = await db.select().from(subscriptions).where(and(eq(subscriptions.odpPortId, odpA.port(6)), inArray(subscriptions.status, ["pending_install", "active", "isolated", "suspended"])));
    expect(live).toEqual([]);

    // konversi ulang: pelanggan & ID yang sama, WO baru, layanan baru
    const again = await post(admin, `/api/leads/${leadIds.tiga}/convert`, convertBody(6));
    expect(again.status, await again.clone().text()).toBe(201);
    const second = await j(again);
    madeWo.push(second.workOrder.id);
    expect(second.customer).toMatchObject({ id: first.customer.id, code: first.customer.code });
    expect(second.subscription.id).not.toBe(first.subscription.id);
    expect(second.workOrder.id).not.toBe(first.workOrder.id);
    expect(second.workOrder.code).not.toBe(first.workOrder.code);
    expect((await db.select().from(customers).where(eq(customers.code, first.customer.code)))).toHaveLength(1);
    const leadDetail = await j(admin(`/api/leads/${leadIds.tiga}`));
    expect(leadDetail.workOrders).toHaveLength(2);
    expect(leadDetail.status).toBe("converted");
  });

  it("pembatalan WO gangguan/RK tidak menyentuh layanan atau lead", async () => {
    const { subscriptionId } = await makeActiveCustomer(4, 7);
    const wo = await createWo(admin, { type: "gangguan", payload: { subscriptionId, complaint: "Putus-putus" } });
    expect((await post(admin, `/api/work-orders/${wo.id}/cancel`, { reason: "Sudah normal" })).status).toBe(200);
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId));
    expect(sub!.status).toBe("active");
  });

  it("WO PSB hanya untuk layanan Menunggu pasang dan satu WO aktif per layanan", async () => {
    const dup = await post(admin, "/api/work-orders", { type: "psb", payload: { subscriptionId: psbSubscription } });
    expect(dup.status).toBe(409);
    const active = await makeActiveCustomer(5, 8);
    const wrong = await post(admin, "/api/work-orders", { type: "psb", payload: { subscriptionId: active.subscriptionId } });
    expect(wrong.status).toBe(409);
    expect((await j(wrong)).error).toContain("Menunggu pasang");
  });

  it("dua WO PSB serentak untuk layanan yang sama: hanya satu yang jadi", async () => {
    // Layanan menunggu pasang tanpa port ODP (semua port uji sudah terpakai oleh skenario lain)
    const [cu] = await db.insert(customers).values({ code: "TSTWO-06", name: "Pelanggan Contoh WO 6", phone: "6281200000106" }).returning();
    madeCustomers.add(cu!.id);
    const [sub] = await db
      .insert(subscriptions)
      .values({ customerId: cu!.id, packageId: pkg15, status: "pending_install", pppoeUsername: "uji-wo-6" })
      .returning();
    const c = { customerId: cu!.id, subscriptionId: sub!.id };
    const results = await Promise.all([
      post(admin, "/api/work-orders", { type: "psb", payload: { subscriptionId: c.subscriptionId } }),
      post(admin, "/api/work-orders", { type: "psb", payload: { subscriptionId: c.subscriptionId } }),
    ]);
    const created = results.filter((r) => r.status === 201);
    for (const r of created) madeWo.push((await j(r.clone())).id);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const rows = await db.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.subscriptionId, c.subscriptionId));
    expect(rows).toHaveLength(1);
  });
});

describe("dispatch ke grup teknisi & pengaturan work_orders", () => {
  it("pengaturan: hanya owner/super_admin mengubah; kunci grup divalidasi", async () => {
    expect((await put(admin, "/api/settings/work_orders", { technicianGroupKey: "technician_group", dispatchOnAssign: true })).status).toBe(403);
    expect((await put(owner, "/api/settings/work_orders", { technicianGroupKey: "Grup Teknisi!", dispatchOnAssign: true })).status).toBe(400);
    expect((await put(owner, "/api/settings/work_orders", { technicianGroupKey: "technician_group" })).status).toBe(400);
    const all = await j(admin("/api/settings"));
    expect(all.work_orders ?? all.settings?.work_orders).toMatchObject({ technicianGroupKey: expect.any(String) });
  });

  it("kirim otomatis dimatikan: WO tetap ditugaskan, dispatch dilewati, bisa kirim manual dari detail", async () => {
    expect((await put(owner, "/api/settings/work_orders", { technicianGroupKey: "technician_group", dispatchOnAssign: false })).status).toBe(200);
    const wo = await createWo(admin, { type: "open_area", payload: { proposedName: "Area Contoh Dispatch" }, technicianIds: [techAStaff] });
    expect(wo.status).toBe("assigned");
    expect(wo.dispatch).toMatchObject({ ok: false, skipped: true });
    expect(wo.messages).toHaveLength(0);
    const sent = await j(post(admin, `/api/work-orders/${wo.id}/dispatch`));
    expect(sent.messages).toHaveLength(1);
    expect(sent.dispatch.text).toContain("BUKA AREA");
  });

  it("kunci grup bisa diganti ke grup lain; grup nonaktif ditolak", async () => {
    await db.update(waTargets).set({ chatId: "120363000000000002@g.us" }).where(eq(waTargets.key, "noc_group"));
    expect((await put(owner, "/api/settings/work_orders", { technicianGroupKey: "noc_group", dispatchOnAssign: true })).status).toBe(200);
    const wo = await createWo(admin, { type: "open_area", payload: { proposedName: "Area Contoh Grup Lain" }, technicianIds: [techAStaff] });
    expect(wo.dispatch.ok).toBe(true);
    expect(wo.messages[0].toChatId).toBe("120363000000000002@g.us");
    await db.update(waTargets).set({ active: false }).where(eq(waTargets.key, "noc_group"));
    const inactive = await post(admin, `/api/work-orders/${wo.id}/dispatch`);
    expect(inactive.status).toBe(400);
    await db.update(waTargets).set({ active: true, chatId: null }).where(eq(waTargets.key, "noc_group"));
    await put(owner, "/api/settings/work_orders", { technicianGroupKey: "technician_group", dispatchOnAssign: true });
  });
});
