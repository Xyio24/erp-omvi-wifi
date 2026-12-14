/**
 * Uji API lead & cek coverage terhadap database uji `<db>_test`.
 * Data fiktif: email *@test.local, nama "Calon Uji ..."/"Pelanggan Contoh ...", area "TSTLD",
 * koordinat di sekitar Monas. Topologi uji ditulis langsung ke DB lalu dihapus lagi di akhir
 * supaya tidak mengganggu file tes lain (mis. jumlah fitur peta di api.test.ts).
 */
import { DEFAULT_COVERAGE_SETTINGS, distanceMeters, type LatLng } from "@omvi/core";
import { and, eq, inArray, like } from "@omvi/db";
import {
  areas,
  attachments,
  auditLogs,
  customers,
  leads,
  odpPorts,
  odps,
  olts,
  packages,
  ponPorts,
  rkPorts,
  rks,
  settings,
  staff,
  staffRoles,
  subscriptions,
} from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
// Respons JSON di tes cukup bertipe any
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

// ---------------------------------------------------------------------------
// Topologi uji: 1 RK dengan 6 ODP di sekitar titik rumah P
// ---------------------------------------------------------------------------

/** Rumah calon pelanggan (fiktif). */
const P: LatLng = { lat: -6.1712, lng: 106.8213 };
/** Titik jauh dari semua ODP uji (~1 km). */
const FAR_POINT: LatLng = { lat: -6.1788, lng: 106.8291 };

type OdpKey = "full" | "near" | "mid" | "far" | "planned" | "noloc";
const ODP_DEFS: {
  key: OdpKey;
  rkPort: number;
  location: LatLng | null;
  status: "active" | "planned";
  live: number[];
  terminated: number[];
}[] = [
  // ~33 m, semua port terpakai
  { key: "full", rkPort: 1, location: { lat: -6.1709, lng: 106.8213 }, status: "active", live: [1, 2, 3, 4, 5, 6, 7, 8], terminated: [] },
  // ~122 m, port 1-2 terpakai, port 3 bekas pelanggan berhenti (kosong lagi)
  { key: "near", rkPort: 2, location: { lat: -6.1712, lng: 106.8224 }, status: "active", live: [1, 2], terminated: [3] },
  // ~199 m, kosong
  { key: "mid", rkPort: 3, location: { lat: -6.173, lng: 106.8213 }, status: "active", live: [], terminated: [] },
  // ~398 m, kosong tapi di luar radius 250 m
  { key: "far", rkPort: 4, location: { lat: -6.1748, lng: 106.8213 }, status: "active", live: [], terminated: [] },
  // ~22 m, masih rencana (belum aktif)
  { key: "planned", rkPort: 5, location: { lat: -6.1714, lng: 106.8213 }, status: "planned", live: [], terminated: [] },
  // aktif tanpa koordinat
  { key: "noloc", rkPort: 6, location: null, status: "active", live: [], terminated: [] },
];

const odpId = {} as Record<OdpKey, string>;
let areaId = "";
let oltId = "";
let pkg15 = "";

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

async function buildTopology() {
  const [olt] = await db.insert(olts).values({ name: "OLT Uji Lead" }).returning();
  oltId = olt!.id;
  const [pon] = await db.insert(ponPorts).values({ oltId, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db.insert(areas).values({ name: "Zona Uji Lead", shortCode: "TSTLD", ponPortId: pon!.id }).returning();
  areaId = area!.id;
  const [rk] = await db.insert(rks).values({ areaId, rkNo: 1, code: "TSTLD 1.1.1.1" }).returning();
  const rkPortRows = await db
    .insert(rkPorts)
    .values(range(8).map((portNo) => ({ rkId: rk!.id, portNo })))
    .returning();
  const [pkg] = await db.select().from(packages).where(eq(packages.name, "15 Mbps"));
  pkg15 = pkg!.id;

  let n = 0;
  for (const def of ODP_DEFS) {
    const [odp] = await db
      .insert(odps)
      .values({
        rkPortId: rkPortRows.find((p) => p.portNo === def.rkPort)!.id,
        code: `TSTLD 1.1.1.1.${def.rkPort}`,
        status: def.status,
        ...(def.location ? { location: def.location } : {}),
      })
      .returning();
    odpId[def.key] = odp!.id;
    const ports = await db
      .insert(odpPorts)
      .values(range(8).map((portNo) => ({ odpId: odp!.id, portNo })))
      .returning();
    const subs = [
      ...def.live.map((portNo) => ({ portNo, status: "active" as const })),
      ...def.terminated.map((portNo) => ({ portNo, status: "terminated" as const })),
    ];
    for (const s of subs) {
      n++;
      const [cu] = await db
        .insert(customers)
        .values({ code: `TSTLD-${String(n).padStart(2, "0")}`, name: `Pelanggan Contoh ${n}` })
        .returning();
      await db.insert(subscriptions).values({
        customerId: cu!.id,
        packageId: pkg15,
        status: s.status,
        odpPortId: ports.find((p) => p.portNo === s.portNo)!.id,
        pppoeUsername: `uji-lead-${n}`,
      });
    }
  }
}

async function cleanup() {
  await db.delete(leads).where(like(leads.name, "Calon Uji%"));
  await db.delete(subscriptions).where(like(subscriptions.pppoeUsername, "uji-lead-%"));
  await db.delete(subscriptions).where(like(subscriptions.pppoeUsername, "uji-padat-%"));
  await db.delete(customers).where(like(customers.code, "TSTLD-%"));
  await db.delete(odps).where(like(odps.code, "TSTLD %"));
  await db.delete(rks).where(like(rks.code, "TSTLD %"));
  await db.delete(areas).where(eq(areas.shortCode, "TSTLD"));
  if (oltId) {
    await db.delete(ponPorts).where(eq(ponPorts.oltId, oltId));
    await db.delete(olts).where(eq(olts.id, oltId));
  }
  await db
    .insert(settings)
    .values({ key: "coverage", value: DEFAULT_COVERAGE_SETTINGS })
    .onConflictDoUpdate({ target: settings.key, set: { value: DEFAULT_COVERAGE_SETTINGS } });
}

/** Jarak PostGIS (spheroid) vs haversine (bola) berbeda < 1%. */
function expectDistance(actual: number, from: LatLng, to: LatLng) {
  const expected = distanceMeters(from, to);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(2, expected * 0.015));
}

const ownOdpIds = () => new Set(Object.values(odpId));
/** Kandidat coverage yang berasal dari topologi uji ini saja (urutan dipertahankan). */
const ownCandidates = (cov: { candidates: { id: string }[] }) => cov.candidates.filter((c) => ownOdpIds().has(c.id));
const keyOf = (id: string) => (Object.entries(odpId).find(([, v]) => v === id)?.[0] ?? id) as OdpKey;

// ---------------------------------------------------------------------------

let owner: Client;
let admin: Client;
let salesA: Client;
let salesB: Client;
let teknisi: Client;
let salesAStaff = "";
let salesBStaff = "";
const lead = {} as Record<"satu" | "dua" | "tiga" | "empat", string>;

beforeAll(async () => {
  const o = await makeUser("lead-owner@test.local", "Uji Lead Owner", ["owner"]);
  const a = await makeUser("lead-admin@test.local", "Uji Lead Admin", ["admin"]);
  const sa = await makeUser("lead-sales-a@test.local", "Sales Contoh A", ["sales"]);
  const sb = await makeUser("lead-sales-b@test.local", "Sales Contoh B", ["sales"]);
  const t = await makeUser("lead-teknisi@test.local", "Uji Lead Teknisi", ["teknisi"]);
  salesAStaff = sa.staffId;
  salesBStaff = sb.staffId;
  owner = await login(o.email, o.password);
  admin = await login(a.email, a.password);
  salesA = await login(sa.email, sa.password);
  salesB = await login(sb.email, sb.password);
  teknisi = await login(t.email, t.password);
  await buildTopology();
});

afterAll(async () => {
  try {
    await cleanup();
  } finally {
    await pool.end();
  }
});

describe("lead: akses & input", () => {
  it("wajib login; teknisi tidak punya akses ke menu lead", async () => {
    expect((await app.request("/api/leads")).status).toBe(401);
    expect((await teknisi("/api/leads")).status).toBe(403);
    expect((await teknisi("/api/leads/board")).status).toBe(403);
    expect((await teknisi("/api/leads", { method: "POST", body: { name: "Calon Uji Teknisi" } })).status).toBe(403);
    expect((await teknisi("/api/leads/coverage", { method: "POST", body: P })).status).toBe(403);
  });

  it("sales membuat lead: tercatat atas namanya, nomor dinormalisasi, coverage ikut dihitung", async () => {
    const res = await salesA("/api/leads", {
      method: "POST",
      body: {
        name: "Calon Uji Satu",
        phone: "0812-0000-0001",
        address: "Jl. Contoh No. 1",
        location: P,
        locationRaw: "-6.1712, 106.8213",
        packageId: pkg15,
        requestedInstallDate: "2026-12-20",
        cashbackInfo: "Cashback contoh 50rb",
        notes: "Rumah cat hijau",
      },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const body = await j(res);
    lead.satu = body.id;
    expect(body).toMatchObject({
      status: "new",
      source: "sales_form",
      closingByStaffId: salesAStaff,
      closingByName: "Sales Contoh A",
      closingByLabel: null,
      phone: "6281200000001",
      packageName: "15 Mbps",
      requestedInstallDate: "2026-12-20",
      access: { view: true, edit: true, delete: false, transitions: ["cancelled"] },
    });
    expect(body.location.lat).toBeCloseTo(P.lat, 9);
    expect(body.coverage.covered).toBe(true);
    expect(ownCandidates(body.coverage).map((c) => keyOf(c.id))).toEqual(["near", "mid"]);

    const log = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "lead"), eq(auditLogs.entityId, lead.satu), eq(auditLogs.action, "lead.create")));
    expect(log).toHaveLength(1);
    expect(log[0]!.actorLabel).toBe("Sales Contoh A");
  });

  it("lead tanpa koordinat tetap bisa disimpan (coverage null); admin boleh memilih sales & sumber", async () => {
    const dua = await j(salesB("/api/leads", { method: "POST", body: { name: "Calon Uji Dua", source: "ae_form", phone: "" } }));
    expect(dua).toMatchObject({ source: "ae_form", closingByStaffId: salesBStaff, phone: null, location: null, coverage: null });
    lead.dua = dua.id;

    const tiga = await j(admin("/api/leads", { method: "POST", body: { name: "Calon Uji Tiga", closingByLabel: "AE 1" } }));
    expect(tiga).toMatchObject({ source: "admin", closingByStaffId: null, closingByLabel: "AE 1" });
    expect(tiga.access).toEqual({ view: true, edit: true, delete: true, transitions: ["scheduled", "rejected", "cancelled"] });
    lead.tiga = tiga.id;

    const empat = await j(
      admin("/api/leads", { method: "POST", body: { name: "Calon Uji Empat", source: "web", closingByStaffId: salesAStaff } }),
    );
    expect(empat).toMatchObject({ source: "web", closingByStaffId: salesAStaff, closingByName: "Sales Contoh A" });
    lead.empat = empat.id;
  });

  it("validasi input ditolak dengan pesan yang jelas", async () => {
    const post = (client: Client, body: unknown) => client("/api/leads", { method: "POST", body });

    const noName = await post(salesA, { phone: "081200000009" });
    expect(noName.status).toBe(400);
    expect((await j(noName)).issues.map((i: { path: string }) => i.path)).toContain("name");

    const badPhone = await j(post(salesA, { name: "Calon Uji X", phone: "12345" }));
    expect(badPhone.issues[0]).toMatchObject({ path: "phone", message: expect.stringContaining("WhatsApp") });

    expect((await post(salesA, { name: "Calon Uji X", location: { lat: 200, lng: 106.8 } })).status).toBe(400);
    const abroad = await j(post(salesA, { name: "Calon Uji X", location: { lat: 40.71, lng: -74.0 } }));
    expect(abroad.issues[0].message).toContain("luar Indonesia");
    expect((await post(salesA, { name: "Calon Uji X", requestedInstallDate: "20-12-2026" })).status).toBe(400);
    expect((await post(salesA, { name: "   " })).status).toBe(400);

    const migration = await post(admin, { name: "Calon Uji X", source: "migration" });
    expect(migration.status).toBe(400);
    expect((await j(migration)).error).toContain("Sumber lead");
    expect((await post(salesA, { name: "Calon Uji X", source: "admin" })).status).toBe(400);
    expect((await post(salesA, { name: "Calon Uji X", source: "bukan_sumber" })).status).toBe(400);

    const unknownId = "00000000-0000-4000-8000-000000000099";
    expect(await j(post(admin, { name: "Calon Uji X", packageId: unknownId }))).toEqual({ error: "Paket tidak ditemukan" });
    expect(await j(post(admin, { name: "Calon Uji X", closingByStaffId: unknownId }))).toEqual({
      error: "Pegawai closing tidak ditemukan",
    });
    // Sales tidak bisa menginput lead atas nama orang lain
    expect((await post(salesA, { name: "Calon Uji X", closingByStaffId: salesBStaff })).status).toBe(403);
    expect((await post(salesA, { name: "Calon Uji X", closingByLabel: "AE 2" })).status).toBe(403);

    expect((await admin("/api/leads/bukan-uuid")).status).toBe(400);
    expect((await admin("/api/leads/00000000-0000-4000-8000-000000000099")).status).toBe(404);
    // Tidak ada lead "Calon Uji X" yang tersimpan dari percobaan di atas
    expect(await db.select().from(leads).where(eq(leads.name, "Calon Uji X"))).toHaveLength(0);
  });
});

describe("lead: daftar, filter & papan", () => {
  const names = (list: { items: { name: string }[] }) => list.items.map((l) => l.name).sort();

  it("sales hanya melihat lead miliknya; lead sales lain dianggap tidak ada", async () => {
    const mine = await j(salesA("/api/leads"));
    expect(names(mine)).toEqual(["Calon Uji Empat", "Calon Uji Satu"]);
    // Filter sales lain diabaikan untuk akun sales
    expect(names(await j(salesA(`/api/leads?closingByStaffId=${salesBStaff}`)))).toEqual(["Calon Uji Empat", "Calon Uji Satu"]);
    expect(names(await j(salesB("/api/leads")))).toEqual(["Calon Uji Dua"]);

    expect((await salesA(`/api/leads/${lead.dua}`)).status).toBe(404);
    expect((await salesA(`/api/leads/${lead.dua}/history`)).status).toBe(404);
    expect((await salesA(`/api/leads/${lead.dua}`, { method: "PATCH", body: { notes: "x" } })).status).toBe(404);
    expect((await salesA(`/api/leads/${lead.dua}/status`, { method: "POST", body: { status: "cancelled" } })).status).toBe(404);
    // Lead tanpa sales (input admin) juga tidak terlihat oleh sales
    expect((await salesA(`/api/leads/${lead.tiga}`)).status).toBe(404);

    const all = await j(admin("/api/leads"));
    expect(names(all)).toEqual(["Calon Uji Dua", "Calon Uji Empat", "Calon Uji Satu", "Calon Uji Tiga"]);
    expect(all.total).toBe(4);
    expect(all.counts).toEqual({ new: 4, scheduled: 0, converted: 0, rejected: 0, cancelled: 0 });
  });

  it("filter status, sumber, sales, pencarian & paginasi", async () => {
    expect(names(await j(admin("/api/leads?source=ae_form")))).toEqual(["Calon Uji Dua"]);
    expect(names(await j(admin("/api/leads?source=ae_form,web")))).toEqual(["Calon Uji Dua", "Calon Uji Empat"]);
    expect(names(await j(admin(`/api/leads?closingByStaffId=${salesAStaff}`)))).toEqual(["Calon Uji Empat", "Calon Uji Satu"]);
    expect(names(await j(admin("/api/leads?q=hijau")))).toEqual(["Calon Uji Satu"]);
    expect(names(await j(admin("/api/leads?q=0812-0000-0001")))).toEqual(["Calon Uji Satu"]);
    expect(names(await j(admin(`/api/leads?q=${encodeURIComponent("100%_")}`)))).toEqual([]);
    expect(names(await j(admin("/api/leads?status=scheduled")))).toEqual([]);

    const page1 = await j(admin("/api/leads?pageSize=3&page=1"));
    const page2 = await j(admin("/api/leads?pageSize=3&page=2"));
    expect(page1.items).toHaveLength(3);
    expect(page2.items).toHaveLength(1);
    expect(page2).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    // Urut terbaru dulu: lead pertama yang dibuat ada di halaman terakhir
    expect(page2.items[0].name).toBe("Calon Uji Satu");

    expect((await admin("/api/leads?status=selesai")).status).toBe(400);
    expect((await admin("/api/leads?pageSize=500")).status).toBe(400);
    expect((await admin("/api/leads?from=2026-12-10&to=2026-12-01")).status).toBe(400);
    expect((await admin("/api/leads?from=10-12-2026")).status).toBe(400);
  });

  it("rentang tanggal masuk dihitung per tanggal WIB; rentang rencana pasang juga bisa", async () => {
    // 15 Jan 2026 17:30 UTC = 16 Jan 00:30 WIB; 15 Jan 03:00 UTC = 15 Jan 10:00 WIB
    await db.update(leads).set({ submittedAt: new Date("2026-01-15T17:30:00Z") }).where(eq(leads.id, lead.dua));
    await db.update(leads).set({ submittedAt: new Date("2026-01-15T03:00:00Z") }).where(eq(leads.id, lead.tiga));
    expect(names(await j(admin("/api/leads?from=2026-01-15&to=2026-01-15")))).toEqual(["Calon Uji Tiga"]);
    expect(names(await j(admin("/api/leads?from=2026-01-16&to=2026-01-16")))).toEqual(["Calon Uji Dua"]);
    expect(names(await j(admin("/api/leads?to=2026-01-31")))).toEqual(["Calon Uji Dua", "Calon Uji Tiga"]);
    expect(names(await j(admin("/api/leads?dateField=install&from=2026-12-20&to=2026-12-20")))).toEqual(["Calon Uji Satu"]);
  });

  it("papan kanban: kolom per status beserta total, sales hanya miliknya", async () => {
    const board = await j(admin("/api/leads/board"));
    expect(board.columns.map((c: { status: string }) => c.status)).toEqual(["new", "scheduled", "converted", "rejected", "cancelled"]);
    expect(board.columns[0]).toMatchObject({ status: "new", total: 4 });
    expect(board.columns[0].items).toHaveLength(4);
    expect(board.columns[0].items[0].access).toBeDefined();

    const mine = await j(salesB("/api/leads/board?status=new,cancelled"));
    expect(mine.columns.map((c: { status: string }) => c.status)).toEqual(["new", "cancelled"]);
    expect(mine.columns[0].items.map((l: { name: string }) => l.name)).toEqual(["Calon Uji Dua"]);
    expect((await admin("/api/leads/board?status=x")).status).toBe(400);
  });
});

describe("lead: status & perubahan data", () => {
  const setStatus = (client: Client, id: string, status: string, note?: string) =>
    client(`/api/leads/${id}/status`, { method: "POST", body: { status, ...(note ? { note } : {}) } });

  it("transisi ilegal ditolak; converted hanya lewat work order", async () => {
    const converted = await setStatus(admin, lead.satu, "converted");
    expect(converted.status).toBe(400);
    expect((await j(converted)).error).toContain("work order PSB");
    expect((await j(setStatus(admin, lead.satu, "new"))).error).toContain("sudah berstatus");
    expect((await setStatus(admin, lead.satu, "selesai")).status).toBe(400);
    // Sales tidak boleh menjadwalkan / menolak, walau lead miliknya
    expect((await setStatus(salesA, lead.satu, "scheduled")).status).toBe(403);
    expect((await setStatus(salesA, lead.satu, "rejected")).status).toBe(403);
    expect((await setStatus(salesA, lead.satu, "converted")).status).toBe(400);
  });

  it("admin menjadwalkan; setelah itu sales tidak bisa lagi mengubah lead tersebut", async () => {
    const scheduled = await j(setStatus(admin, lead.satu, "scheduled", "Survey hari Sabtu"));
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.access).toEqual({ view: true, edit: true, delete: false, transitions: ["rejected", "cancelled"] });

    const asSales = await j(salesA(`/api/leads/${lead.satu}`));
    expect(asSales.access).toEqual({ view: true, edit: false, delete: false, transitions: [] });
    expect((await salesA(`/api/leads/${lead.satu}`, { method: "PATCH", body: { notes: "ubah" } })).status).toBe(403);
    expect((await setStatus(salesA, lead.satu, "cancelled")).status).toBe(403);

    expect((await setStatus(admin, lead.satu, "new")).status).toBe(400);
    expect((await setStatus(admin, lead.satu, "converted")).status).toBe(400);
    const edited = await j(admin(`/api/leads/${lead.satu}`, { method: "PATCH", body: { address: "Jl. Contoh No. 1A" } }));
    expect(edited.address).toBe("Jl. Contoh No. 1A");
    expect(edited.coverage.covered).toBe(true);
  });

  it("status final tidak bisa diubah lagi", async () => {
    expect((await j(setStatus(admin, lead.satu, "rejected", "Di luar jangkauan"))).status).toBe("rejected");
    const again = await setStatus(admin, lead.satu, "cancelled");
    expect(again.status).toBe(400);
    expect((await j(again)).error).toContain("sudah final");
    expect((await admin(`/api/leads/${lead.satu}`, { method: "PATCH", body: { notes: "ubah" } })).status).toBe(409);
  });

  it("sales boleh mengubah & membatalkan lead miliknya yang masih baru", async () => {
    const res = await salesA(`/api/leads/${lead.empat}`, {
      method: "PATCH",
      body: { phone: "0812 0000 0004", packageInterest: "Paket keluarga", location: P },
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await j(res);
    expect(body).toMatchObject({ phone: "6281200000004", packageInterest: "Paket keluarga", closingByStaffId: salesAStaff });
    expect(body.coverage.covered).toBe(true);

    expect((await salesA(`/api/leads/${lead.empat}`, { method: "PATCH", body: { closingByStaffId: salesBStaff } })).status).toBe(403);
    expect((await salesA(`/api/leads/${lead.empat}`, { method: "PATCH", body: { source: "web" } })).status).toBe(400);
    expect((await salesA(`/api/leads/${lead.empat}`, { method: "PATCH", body: { name: "" } })).status).toBe(400);

    expect((await j(setStatus(salesA, lead.empat, "cancelled", "Pelanggan batal"))).status).toBe("cancelled");
    expect((await salesA(`/api/leads/${lead.empat}`, { method: "PATCH", body: { notes: "ubah" } })).status).toBe(403);
  });

  it("riwayat lead diambil dari audit log (terbaru dulu)", async () => {
    const history = await j(salesA(`/api/leads/${lead.satu}/history`));
    expect(history.map((h: { kind: string }) => h.kind)).toEqual(["status", "update", "status", "create"]);
    expect(history[0]).toMatchObject({ fromStatus: "scheduled", toStatus: "rejected", note: "Di luar jangkauan", actor: "Uji Lead Admin" });
    expect(history[1]).toMatchObject({ kind: "update", fields: ["address"] });
    expect(history[2]).toMatchObject({ fromStatus: "new", toStatus: "scheduled", note: "Survey hari Sabtu" });
    expect(history[3]).toMatchObject({ kind: "create", actor: "Sales Contoh A" });

    const counts = (await j(admin("/api/leads"))).counts;
    expect(counts).toEqual({ new: 2, scheduled: 0, converted: 0, rejected: 1, cancelled: 1 });
  });
});

describe("lead: hapus", () => {
  it("hanya admin; lead terjadwal tidak bisa dihapus; penghapusan tercatat", async () => {
    expect((await salesB(`/api/leads/${lead.dua}`, { method: "DELETE" })).status).toBe(403);

    await admin(`/api/leads/${lead.tiga}/status`, { method: "POST", body: { status: "scheduled" } });
    const blocked = await admin(`/api/leads/${lead.tiga}`, { method: "DELETE" });
    expect(blocked.status).toBe(409);
    expect((await j(blocked)).error).toContain("tidak bisa dihapus");

    // Lampiran lead (link eksternal: tanpa file di penyimpanan) ikut terhapus bersama lead
    const [foto] = await db
      .insert(attachments)
      .values({ ownerType: "lead", ownerId: lead.dua, kind: "house", externalUrl: "https://example.com/foto-rumah-uji.jpg" })
      .returning();

    expect((await admin(`/api/leads/${lead.dua}`, { method: "DELETE" })).status).toBe(204);
    expect((await admin(`/api/leads/${lead.dua}`)).status).toBe(404);
    expect(await db.select().from(attachments).where(eq(attachments.id, foto!.id))).toEqual([]);
    const fotoLogs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, foto!.id), eq(auditLogs.action, "attachment.delete")));
    expect(fotoLogs).toHaveLength(1);
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, lead.dua), eq(auditLogs.action, "lead.delete")));
    expect((log?.before as { name?: string } | undefined)?.name).toBe("Calon Uji Dua");
  });
});

describe("cek coverage", () => {
  const coverage = (client: Client, point: unknown) => client("/api/leads/coverage", { method: "POST", body: point });

  it("ODP penuh, belum aktif, tanpa koordinat & di luar radius tidak dihitung", async () => {
    const res = await coverage(salesA, P);
    expect(res.status).toBe(200);
    const body = await j(res);
    expect(body).toMatchObject({ covered: true, maxDistanceM: 250, maxResults: 5, nearestOutside: null });
    const own = ownCandidates(body);
    expect(own.map((c) => keyOf(c.id))).toEqual(["near", "mid"]);

    const near = body.candidates.find((c: { id: string }) => c.id === odpId.near);
    expect(near).toMatchObject({ code: "TSTLD 1.1.1.1.2", freeCount: 6, freePorts: [3, 4, 5, 6, 7, 8] });
    expectDistance(near.distanceM, P, ODP_DEFS[1]!.location!);
    const mid = body.candidates.find((c: { id: string }) => c.id === odpId.mid);
    expect(mid).toMatchObject({ freeCount: 8, freePorts: [1, 2, 3, 4, 5, 6, 7, 8] });
    expectDistance(mid.distanceM, P, ODP_DEFS[2]!.location!);
    for (const c of body.candidates) expect(c.distanceM).toBeLessThanOrEqual(250);
  });

  it("tidak ter-cover bila semua ODP berport kosong di luar radius", async () => {
    const body = await j(coverage(admin, FAR_POINT));
    expect(body.covered).toBe(false);
    expect(body.candidates).toEqual([]);
    expect(body.nearestOutside).not.toBeNull();
    expect(body.nearestOutside.distanceM).toBeGreaterThan(250);
  });

  it("radius & jumlah kandidat mengikuti pengaturan coverage (hanya owner/super admin yang boleh mengubah)", async () => {
    const put = (client: Client, value: unknown) => client("/api/settings/coverage", { method: "PUT", body: value });
    try {
      expect((await put(admin, { maxDistanceM: 500, maxResults: 5 })).status).toBe(403);
      expect((await put(owner, { maxDistanceM: 0, maxResults: 5 })).status).toBe(400);
      expect((await put(owner, { maxDistanceM: 250, maxResults: 50 })).status).toBe(400);

      expect((await put(owner, { maxDistanceM: 500, maxResults: 5 })).status).toBe(200);
      const wide = await j(coverage(salesA, P));
      expect(ownCandidates(wide).map((c) => keyOf(c.id))).toEqual(["near", "mid", "far"]);
      const far = wide.candidates.find((c: { id: string }) => c.id === odpId.far);
      expectDistance(far.distanceM, P, ODP_DEFS[3]!.location!);

      expect((await put(owner, { maxDistanceM: 250, maxResults: 1 })).status).toBe(200);
      const one = await j(coverage(salesA, P));
      expect(one.candidates.map((c: { id: string }) => c.id)).toEqual([odpId.near]);
    } finally {
      expect((await put(owner, DEFAULT_COVERAGE_SETTINGS)).status).toBe(200);
    }
    expect((await j(owner("/api/settings"))).coverage).toEqual({ maxDistanceM: 250, maxResults: 5 });
  });

  it("titik tidak valid ditolak", async () => {
    expect((await coverage(salesA, { lat: 100, lng: 106.8 })).status).toBe(400);
    expect((await coverage(salesA, {})).status).toBe(400);
    expect((await coverage(salesA, { lat: "-6.17", lng: 106.82 })).status).toBe(400);
  });

  it("menu topologi memakai query ODP yang sama (terdekat & tersedia)", async () => {
    const nearest = await j(owner(`/api/topology/odps/nearest?lat=${P.lat}&lng=${P.lng}&limit=3`));
    expect(nearest[0]).toMatchObject({ id: odpId.near, freeCount: 6, freePorts: [3, 4, 5, 6, 7, 8] });
    const withFull = await j(owner(`/api/topology/odps/nearest?lat=${P.lat}&lng=${P.lng}&limit=3&onlyFree=0`));
    expect(withFull[0]).toMatchObject({ id: odpId.full, freeCount: 0, freePorts: [] });

    const available = await j(owner(`/api/topology/odps/available?areaId=${areaId}`));
    expect(available.map((o: { code: string }) => o.code)).toEqual([
      "TSTLD 1.1.1.1.2",
      "TSTLD 1.1.1.1.3",
      "TSTLD 1.1.1.1.4",
      "TSTLD 1.1.1.1.6",
    ]);
    expect(available[0]).toMatchObject({ id: odpId.near, usedCount: 2, freePorts: [3, 4, 5, 6, 7, 8] });
    // ODP penuh tidak muncul, dan pelanggan berhenti tidak mengunci port
    const ids = new Set(available.map((o: { id: string }) => o.id));
    expect(ids.has(odpId.full)).toBe(false);
    const live = await db
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(and(like(subscriptions.pppoeUsername, "uji-lead-%"), inArray(subscriptions.status, ["active"])));
    expect(live).toHaveLength(10);
  });
});

describe("cek coverage di kawasan padat", () => {
  const coverage = (client: Client, point: unknown) => client("/api/leads/coverage", { method: "POST", body: point });
  const put = (client: Client, value: unknown) => client("/api/settings/coverage", { method: "PUT", body: value });
  /** Rumah fiktif di tengah kerumunan ODP penuh, jauh (>250 m) dari topologi uji lain. */
  const Q: LatLng = { lat: -6.177, lng: 106.824 };
  /** Satu-satunya ODP berport kosong di sekitar Q: ~144 m, masih dalam radius bawaan 250 m. */
  const FREE_LOC: LatLng = { lat: -6.1783, lng: 106.824 };
  /** Lebih dari batas kandidat KNN (50) ODP penuh, semuanya dalam ~25 m dari Q. */
  const FULL_COUNT = 51;
  const fullIds = new Set<string>();
  let freeId = "";

  beforeAll(async () => {
    const full = await db
      .insert(odps)
      .values(
        range(FULL_COUNT).map((n) => ({
          code: `TSTLD PADAT ${n}`,
          location: {
            lat: Q.lat + (Math.floor((n - 1) / 8) - 3) * 0.00005,
            lng: Q.lng + (((n - 1) % 8) - 3.5) * 0.00005,
          },
        })),
      )
      .returning({ id: odps.id });
    for (const o of full) fullIds.add(o.id);
    // ODP penuh: 1 port yang sedang dipakai pelanggan aktif
    const ports = await db
      .insert(odpPorts)
      .values(full.map((o) => ({ odpId: o.id, portNo: 1 })))
      .returning({ id: odpPorts.id });
    const custs = await db
      .insert(customers)
      .values(range(FULL_COUNT).map((n) => ({ code: `TSTLD-P${String(n).padStart(2, "0")}`, name: `Pelanggan Contoh Padat ${n}` })))
      .returning({ id: customers.id });
    await db.insert(subscriptions).values(
      ports.map((p, i) => ({
        customerId: custs[i]!.id,
        packageId: pkg15,
        status: "active" as const,
        odpPortId: p.id,
        pppoeUsername: `uji-padat-${i + 1}`,
      })),
    );

    const [free] = await db.insert(odps).values({ code: "TSTLD PADAT KOSONG", location: FREE_LOC }).returning({ id: odps.id });
    freeId = free!.id;
    await db.insert(odpPorts).values(range(8).map((portNo) => ({ odpId: freeId, portNo })));
  });

  afterAll(async () => {
    await db.delete(subscriptions).where(like(subscriptions.pppoeUsername, "uji-padat-%"));
    await db.delete(customers).where(like(customers.code, "TSTLD-P%"));
    await db.delete(odps).where(like(odps.code, "TSTLD PADAT%"));
  });

  it("ODP berport kosong dalam radius tetap ditemukan walau >50 ODP penuh lebih dekat", async () => {
    const body = await j(coverage(salesA, Q));
    expect(body).toMatchObject({ covered: true, maxDistanceM: 250, nearestOutside: null });
    const ids: string[] = body.candidates.map((c: { id: string }) => c.id);
    expect(ids).toContain(freeId);
    expect(ids.filter((id) => fullIds.has(id))).toEqual([]);
    const free = body.candidates.find((c: { id: string }) => c.id === freeId);
    expect(free).toMatchObject({ freeCount: 8, freePorts: range(8) });
    expectDistance(free.distanceM, Q, FREE_LOC);
  });

  it("nearestOutside & ODP terdekat di menu topologi juga melewati ODP penuh", async () => {
    try {
      // Radius 10 m: hanya ODP penuh di dalamnya, jadi tidak ter-cover
      expect((await put(owner, { maxDistanceM: 10, maxResults: 5 })).status).toBe(200);
      const body = await j(coverage(salesA, Q));
      expect(body.covered).toBe(false);
      expect(body.candidates).toEqual([]);
      expect(body.nearestOutside?.id).toBe(freeId);
    } finally {
      expect((await put(owner, DEFAULT_COVERAGE_SETTINGS)).status).toBe(200);
    }

    const nearest = await j(owner(`/api/topology/odps/nearest?lat=${Q.lat}&lng=${Q.lng}&limit=1`));
    expect(nearest.map((o: { id: string }) => o.id)).toEqual([freeId]);
    const withFull = await j(owner(`/api/topology/odps/nearest?lat=${Q.lat}&lng=${Q.lng}&limit=3&onlyFree=0`));
    expect(withFull).toHaveLength(3);
    for (const o of withFull) expect(o).toMatchObject({ freeCount: 0, freePorts: [] });
    expect(withFull.every((o: { id: string }) => fullIds.has(o.id))).toBe(true);
  });
});
