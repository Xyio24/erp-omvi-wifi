/**
 * Uji API jalur kabel (/api/cables) terhadap database uji `<db>_test`.
 * Data fiktif: email kabel-*@test.local, area "TSTKB", koordinat sintetis di sekitar Monas.
 * Topologi & kabel uji dihapus lagi di akhir supaya tidak mengganggu file tes lain
 * (mis. jumlah fitur peta & urutan area di api.test.ts).
 */
import { pathLengthMeters, type Position } from "@omvi/core";
import { and, eq, inArray, like } from "@omvi/db";
import { areas, auditLogs, cableSegments, odpPorts, odps, olts, ponPorts, rkPorts, rks, staff, staffRoles } from "@omvi/db/schema";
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
  return { email, password };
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
// Topologi uji: OLT -> area (dengan polygon cakupan) -> RK 1 -> ODP di port 3
// ---------------------------------------------------------------------------
const OLT_POS: Position = [106.8222, -6.1702];
const RK_POS: Position = [106.8272, -6.1752];
const ODP_POS: Position = [106.8282, -6.1762];
/** Cakupan area: kotak ~1,1 km di sekitar RK/ODP. */
const COVERAGE: Position[] = [
  [106.822, -6.171],
  [106.832, -6.171],
  [106.832, -6.181],
  [106.822, -6.181],
  [106.822, -6.171],
];

let oltId = "";
let areaId = "";
let rkId = "";
let rk2Id = "";
let odpId = "";

async function buildTopology() {
  const [olt] = await db.insert(olts).values({ name: "OLT Kabel Uji", location: { lat: OLT_POS[1], lng: OLT_POS[0] } }).returning();
  oltId = olt!.id;
  const [pon] = await db.insert(ponPorts).values({ oltId, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db
    .insert(areas)
    .values({ name: "Zona Kabel Uji", shortCode: "TSTKB", ponPortId: pon!.id, coverage: { type: "Polygon", coordinates: [COVERAGE] } })
    .returning();
  areaId = area!.id;
  const [rk] = await db
    .insert(rks)
    .values({ areaId, rkNo: 1, code: "TSTKB 1.1.1.1", location: { lat: RK_POS[1], lng: RK_POS[0] } })
    .returning();
  rkId = rk!.id;
  const [rk2] = await db.insert(rks).values({ areaId, rkNo: 2, code: "TSTKB 1.1.1.2" }).returning();
  rk2Id = rk2!.id;
  const ports = await db
    .insert(rkPorts)
    .values(Array.from({ length: 8 }, (_, i) => ({ rkId, portNo: i + 1 })))
    .returning();
  const [odp] = await db
    .insert(odps)
    .values({ rkPortId: ports.find((p) => p.portNo === 3)!.id, code: "TSTKB 1.1.1.1.3", location: { lat: ODP_POS[1], lng: ODP_POS[0] } })
    .returning();
  odpId = odp!.id;
  await db.insert(odpPorts).values(Array.from({ length: 8 }, (_, i) => ({ odpId, portNo: i + 1 })));
}

async function cleanup() {
  const ids = [oltId, rkId, rk2Id, odpId].filter(Boolean);
  if (ids.length) {
    await db.delete(cableSegments).where(inArray(cableSegments.fromId, ids));
    await db.delete(cableSegments).where(inArray(cableSegments.toId, ids));
  }
  await db.delete(cableSegments).where(like(cableSegments.name, "Kabel Uji%"));
  await db.delete(odps).where(like(odps.code, "TSTKB %"));
  await db.delete(rks).where(like(rks.code, "TSTKB %"));
  await db.delete(areas).where(eq(areas.shortCode, "TSTKB"));
  if (oltId) {
    await db.delete(ponPorts).where(eq(ponPorts.oltId, oltId));
    await db.delete(olts).where(eq(olts.id, oltId));
  }
}

const line = (...coords: Position[]) => ({ type: "LineString", coordinates: coords });
/** Jalur RK -> belokan -> ODP (~221 m). */
const RK_TO_ODP = line(RK_POS, [106.8282, -6.1752], ODP_POS);

/** Panjang PostGIS (spheroid) vs haversine (bola) berbeda < 1%. */
function expectLength(actual: number, coords: Position[]) {
  const expected = pathLengthMeters(coords);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(expected * 0.01);
}

let owner: Client;
let admin: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let kasir: Client;

beforeAll(async () => {
  await buildTopology();
  const defs: [string, string, StaffRole][] = [
    ["kabel-owner@test.local", "Uji Kabel Owner", "owner"],
    ["kabel-admin@test.local", "Uji Kabel Admin", "admin"],
    ["kabel-noc@test.local", "Uji Kabel NOC", "noc"],
    ["kabel-teknisi@test.local", "Uji Kabel Teknisi", "teknisi"],
    ["kabel-sales@test.local", "Uji Kabel Sales", "sales"],
    ["kabel-kasir@test.local", "Uji Kabel Kasir", "kasir"],
  ];
  const clients: Client[] = [];
  for (const [email, name, role] of defs) {
    const u = await makeUser(email, name, [role]);
    clients.push(await login(u.email, u.password));
  }
  [owner, admin, noc, teknisi, sales, kasir] = clients as [Client, Client, Client, Client, Client, Client];
});

afterAll(async () => {
  try {
    await cleanup();
  } finally {
    await pool.end();
  }
});

describe("jalur kabel: validasi", () => {
  const post = (body: unknown) => noc("/api/cables", { method: "POST", body });
  const issues = async (r: Promise<Response>) => {
    const res = await r;
    expect(res.status).toBe(400);
    const body = await j(res);
    return (body.issues ?? []).map((i: { message: string }) => i.message).join(" | ") || body.error;
  };

  it("jalur wajib LineString 2..500 titik dengan lat/lng valid", async () => {
    expect(await issues(post({}))).toBeTruthy();
    expect(await issues(post({ path: { type: "Point", coordinates: RK_POS } }))).toBeTruthy();
    expect(await issues(post({ path: line(RK_POS) }))).toContain("minimal 2 titik");
    const many = Array.from({ length: 501 }, (_, i): Position => [106.82 + i * 1e-5, -6.175]);
    expect(await issues(post({ path: line(...many) }))).toContain("maksimal 500 titik");
    expect(await issues(post({ path: line(RK_POS, [106.8282, -95]) }))).toContain("Titik 2: latitude harus -90..90");
    expect(await issues(post({ path: line([190, -6.17], RK_POS) }))).toContain("Titik 1: longitude harus -180..180");
    expect(await issues(post({ path: line(RK_POS, [106.8272, "-6.17"] as unknown as Position) }))).toBeTruthy();
  });

  it("menolak titik berurutan yang kembar", async () => {
    expect(await issues(post({ path: line(RK_POS, RK_POS, ODP_POS) }))).toContain("Titik 2 sama dengan titik sebelumnya");
  });

  it("jumlah core, panjang & teks dibatasi", async () => {
    expect(await issues(post({ path: RK_TO_ODP, coreCount: 0 }))).toBeTruthy();
    expect(await issues(post({ path: RK_TO_ODP, coreCount: 2.5 }))).toBeTruthy();
    expect(await issues(post({ path: RK_TO_ODP, lengthM: -1 }))).toBeTruthy();
    expect(await issues(post({ path: RK_TO_ODP, name: "x".repeat(121) }))).toContain("Nama maksimal 120 karakter");
  });

  it("ujung kabel harus OLT/RK/ODP yang ada dan tidak boleh sama", async () => {
    expect(await issues(post({ path: RK_TO_ODP, from: { type: "pelanggan", id: rkId } }))).toBeTruthy();
    expect(await issues(post({ path: RK_TO_ODP, from: { type: "rk", id: "bukan-uuid" } }))).toBeTruthy();
    const missing = await post({ path: RK_TO_ODP, from: { type: "rk", id: odpId } });
    expect(missing.status).toBe(400);
    expect((await j(missing)).error).toBe("RK ujung awal kabel tidak ditemukan");
    const missingTo = await post({ path: RK_TO_ODP, to: { type: "odp", id: rkId } });
    expect((await j(missingTo)).error).toBe("ODP ujung akhir kabel tidak ditemukan");
    const same = await post({ path: RK_TO_ODP, from: { type: "rk", id: rkId }, to: { type: "rk", id: rkId } });
    expect(same.status).toBe(400);
    expect((await j(same)).error).toContain("tidak boleh titik yang sama");
  });

  it("ID di URL harus UUID; kabel yang tidak ada = 404", async () => {
    expect((await teknisi("/api/cables/bukan-uuid")).status).toBe(400);
    expect((await teknisi("/api/cables/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    const patch = await noc("/api/cables/00000000-0000-4000-8000-000000000000", { method: "PATCH", body: { name: "Kabel Uji X" } });
    expect(patch.status).toBe(404);
    const del = await noc("/api/cables/00000000-0000-4000-8000-000000000000", { method: "DELETE" });
    expect(del.status).toBe(404);
  });
});

describe("jalur kabel: RBAC", () => {
  it("wajib login", async () => {
    expect((await app.request("/api/cables")).status).toBe(401);
    expect((await app.request("/api/cables/summary")).status).toBe(401);
  });

  it("teknisi, sales & kasir hanya bisa membaca", async () => {
    expect((await teknisi("/api/cables")).status).toBe(200);
    expect((await sales("/api/cables")).status).toBe(200);
    expect((await kasir("/api/cables/summary")).status).toBe(200);
    for (const client of [teknisi, sales, kasir]) {
      const res = await client("/api/cables", { method: "POST", body: { path: RK_TO_ODP, name: "Kabel Uji Terlarang" } });
      expect(res.status).toBe(403);
    }
    const [row] = await db
      .insert(cableSegments)
      .values({ name: "Kabel Uji RBAC", path: { type: "LineString", coordinates: [RK_POS, ODP_POS] } })
      .returning();
    expect((await teknisi(`/api/cables/${row!.id}`, { method: "PATCH", body: { name: "Kabel Uji Diubah" } })).status).toBe(403);
    expect((await teknisi(`/api/cables/${row!.id}`, { method: "DELETE" })).status).toBe(403);
    expect((await sales(`/api/cables/${row!.id}`, { method: "DELETE" })).status).toBe(403);
    // admin boleh menghapus
    expect((await admin(`/api/cables/${row!.id}`, { method: "DELETE" })).status).toBe(204);
  });
});

describe("jalur kabel: tambah, ubah, hapus", () => {
  let autoId = "";
  let manualId = "";

  it("NOC menggambar kabel RK -> ODP: panjang dihitung server, label ujung ikut", async () => {
    const res = await noc("/api/cables", {
      method: "POST",
      body: {
        name: "Kabel Uji Distribusi",
        cableType: "ADSS",
        coreCount: 12,
        path: RK_TO_ODP,
        from: { type: "rk", id: rkId },
        to: { type: "odp", id: odpId },
        notes: "  lewat tiang  ",
      },
    });
    expect(res.status).toBe(201);
    const f = await j(res);
    expect(f.type).toBe("Feature");
    expect(f.geometry).toEqual(RK_TO_ODP);
    expect(f.properties).toMatchObject({
      kind: "cable",
      name: "Kabel Uji Distribusi",
      cableType: "ADSS",
      coreCount: 12,
      fromType: "rk",
      fromId: rkId,
      fromLabel: "TSTKB 1.1.1.1",
      toType: "odp",
      toId: odpId,
      toLabel: "TSTKB 1.1.1.1.3",
      lengthAuto: true,
      notes: "lewat tiang",
    });
    expectLength(f.properties.lengthM, RK_TO_ODP.coordinates);
    expect(f.properties.lengthM).toBe(f.properties.pathLengthM);
    autoId = f.properties.id;

    const one = await j(teknisi(`/api/cables/${autoId}`));
    expect(one).toEqual(f);
  });

  it("panjang manual dari lapangan disimpan apa adanya", async () => {
    const res = await admin("/api/cables", {
      method: "POST",
      body: { name: "Kabel Uji Feeder", coreCount: 24, lengthM: 350, path: line(OLT_POS, RK_POS), from: { type: "olt", id: oltId }, to: { type: "rk", id: rkId } },
    });
    expect(res.status).toBe(201);
    const f = await j(res);
    expect(f.properties).toMatchObject({ lengthM: 350, lengthAuto: false, fromLabel: "OLT Kabel Uji", toLabel: "TSTKB 1.1.1.1" });
    expectLength(f.properties.pathLengthM, [OLT_POS, RK_POS]);
    manualId = f.properties.id;
  });

  it("daftar kabel berupa GeoJSON FeatureCollection", async () => {
    const fc = await j(teknisi("/api/cables"));
    expect(fc.type).toBe("FeatureCollection");
    const ids = fc.features.map((f: { properties: { id: string } }) => f.properties.id);
    expect(ids).toEqual(expect.arrayContaining([autoId, manualId]));
    expect(fc.features.every((f: { properties: { kind: string } }) => f.properties.kind === "cable")).toBe(true);
  });

  it("ubah jalur: panjang otomatis ikut dihitung ulang, panjang manual dipertahankan", async () => {
    const shorter = line(RK_POS, ODP_POS);
    const a = await j(noc(`/api/cables/${autoId}`, { method: "PATCH", body: { path: shorter } }));
    expect(a.geometry).toEqual(shorter);
    expect(a.properties.lengthAuto).toBe(true);
    expectLength(a.properties.lengthM, shorter.coordinates);
    expect(a.properties.fromLabel).toBe("TSTKB 1.1.1.1"); // ujung tidak dikirim = tidak berubah

    const bent = line(OLT_POS, [106.8272, -6.1702], RK_POS);
    const m = await j(noc(`/api/cables/${manualId}`, { method: "PATCH", body: { path: bent } }));
    expect(m.properties.lengthM).toBe(350);
    expect(m.properties.lengthAuto).toBe(false);
    expectLength(m.properties.pathLengthM, bent.coordinates);

    // lengthM null = kembali otomatis
    const reset = await j(noc(`/api/cables/${manualId}`, { method: "PATCH", body: { lengthM: null } }));
    expect(reset.properties.lengthAuto).toBe(true);
    expectLength(reset.properties.lengthM, bent.coordinates);
  });

  it("ubah data & ujung kabel; ujung bisa dilepas", async () => {
    const res = await noc(`/api/cables/${autoId}`, {
      method: "PATCH",
      body: { name: "Kabel Uji Distribusi 2", cableType: "", from: null, to: { type: "rk", id: rk2Id } },
    });
    expect(res.status).toBe(200);
    const f = await j(res);
    expect(f.properties).toMatchObject({
      name: "Kabel Uji Distribusi 2",
      cableType: null,
      fromType: null,
      fromId: null,
      fromLabel: null,
      toType: "rk",
      toLabel: "TSTKB 1.1.1.2",
      coreCount: 12,
    });
    // Ujung akhir sama dengan ujung awal yang tersimpan -> ditolak
    const fromRk2 = await noc(`/api/cables/${autoId}`, { method: "PATCH", body: { from: { type: "rk", id: rk2Id } } });
    expect(fromRk2.status).toBe(400);
    const missing = await noc(`/api/cables/${autoId}`, { method: "PATCH", body: { to: { type: "odp", id: oltId } } });
    expect((await j(missing)).error).toBe("ODP ujung akhir kabel tidak ditemukan");
    const badPath = await noc(`/api/cables/${autoId}`, { method: "PATCH", body: { path: line(RK_POS, RK_POS) } });
    expect(badPath.status).toBe(400);
  });

  it("total panjang per area & per RK", async () => {
    // Kabel tanpa ujung di dalam cakupan area -> masuk area; di luar semua area -> tidak terpetakan
    const inside = await j(
      noc("/api/cables", { method: "POST", body: { name: "Kabel Uji Bebas", lengthM: 40, path: line([106.825, -6.175], [106.8253, -6.175]) } }),
    );
    const outside = await j(
      noc("/api/cables", { method: "POST", body: { name: "Kabel Uji Luar", lengthM: 60, path: line([106.84, -6.19], [106.8403, -6.19]) } }),
    );
    const all = await j(teknisi("/api/cables"));
    const own = new Set([autoId, manualId, inside.properties.id, outside.properties.id]);
    const len = (id: string) => all.features.find((f: { properties: { id: string } }) => f.properties.id === id).properties.lengthM as number;

    const s = await j(teknisi("/api/cables/summary"));
    const rk1 = s.rks.find((r: { rkId: string }) => r.rkId === rkId);
    const rk2 = s.rks.find((r: { rkId: string }) => r.rkId === rk2Id);
    // RK 1: kabel feeder OLT -> RK 1. RK 2: kabel yang ujung akhirnya dipindah ke RK 2.
    expect(rk1).toEqual({ rkId, count: 1, totalM: len(manualId) });
    expect(rk2).toEqual({ rkId: rk2Id, count: 1, totalM: len(autoId) });
    const area = s.areas.find((a: { areaId: string }) => a.areaId === areaId);
    expect(area.count).toBe(3);
    expect(area.totalM).toBeCloseTo(len(manualId) + len(autoId) + 40, 1);
    expect(s.unassigned.count).toBeGreaterThanOrEqual(1);
    expect(s.unassigned.totalM).toBeGreaterThanOrEqual(60);
    expect(own.size).toBe(4);
  });

  it("layer kabel di /api/map/features ikut berisi kabel", async () => {
    const fc = await j(teknisi("/api/map/features?layers=cables"));
    expect(fc.features.some((f: { properties: { id: string } }) => f.properties.id === autoId)).toBe(true);
  });

  it("hapus kabel lalu tidak bisa dibuka lagi", async () => {
    expect((await noc(`/api/cables/${manualId}`, { method: "DELETE" })).status).toBe(204);
    expect((await teknisi(`/api/cables/${manualId}`)).status).toBe(404);
    expect((await noc(`/api/cables/${manualId}`, { method: "DELETE" })).status).toBe(404);
  });

  it("setiap perubahan tercatat di audit log", async () => {
    const logs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, "cable"), inArray(auditLogs.entityId, [autoId, manualId])));
    const actions = logs.map((l) => `${l.action}:${l.actorLabel}`).sort();
    expect(actions).toEqual(
      expect.arrayContaining([
        "cable.create:Uji Kabel NOC",
        "cable.create:Uji Kabel Admin",
        "cable.update:Uji Kabel NOC",
        "cable.delete:Uji Kabel NOC",
      ]),
    );
    const del = logs.find((l) => l.action === "cable.delete");
    expect(del?.entityId).toBe(manualId);
    expect(JSON.stringify(del?.before)).toContain("Kabel Uji Feeder");
    const update = logs.find((l) => l.action === "cable.update" && l.entityId === autoId && JSON.stringify(l.after).includes("Distribusi 2"));
    expect(update).toBeTruthy();
    // Owner tetap boleh semua aksi
    expect((await owner(`/api/cables/${autoId}`, { method: "PATCH", body: { notes: null } })).status).toBe(200);
  });
});
