/**
 * Uji API end-to-end (Hono app.request) terhadap database uji `<db>_test`.
 * Data uji fiktif: email *.test.local, nama "Uji ...", area "TST".
 */
import { auditLogs, eq, staff, staffRoles } from "@omvi/db";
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

async function makeUser(email: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji ${roles.join("+")}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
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

let owner: Client;
let teknisi: Client;
let admin: Client;

beforeAll(async () => {
  const o = await makeUser("owner@test.local", ["owner"]);
  const t = await makeUser("teknisi@test.local", ["teknisi"]);
  const a = await makeUser("admin@test.local", ["admin"]);
  owner = await login(o.email, o.password);
  teknisi = await login(t.email, t.password);
  admin = await login(a.email, a.password);
});

afterAll(() => pool.end());

describe("auth & RBAC", () => {
  it("health publik, route lain wajib login", async () => {
    expect((await app.request("/api/health")).status).toBe(200);
    const res = await app.request("/api/me");
    expect(res.status).toBe(401);
    expect(await j(res)).toEqual({ error: "Silakan login terlebih dahulu" });
  });

  it("sign-up publik dimatikan", async () => {
    const res = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "asing@test.local", password: "password-123", name: "Asing" }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("/me berisi role pegawai", async () => {
    const me = await j(owner("/api/me"));
    expect(me.roles).toEqual(["owner"]);
    expect(me.staffId).toBeTruthy();
  });

  it("teknisi tidak bisa mengubah topologi / template", async () => {
    expect((await teknisi("/api/topology/areas", { method: "POST", body: { name: "X", shortCode: "XX" } })).status).toBe(403);
    expect((await teknisi("/api/message-templates/ISOLIR", { method: "PUT", body: { body: "x" } })).status).toBe(403);
    // tapi boleh membaca
    expect((await teknisi("/api/topology/areas")).status).toBe(200);
  });
});

describe("pegawai & role istimewa", () => {
  it("admin tidak boleh mengubah data pegawai ber-role owner (keputusan #133), juga tidak memberi/mencabut role owner", async () => {
    const list = await j(owner("/api/staff"));
    const ownerStaff = list.find((s: { email: string }) => s.email === "owner@test.local");
    const keep = await admin(`/api/staff/${ownerStaff.id}`, { method: "PATCH", body: { phone: "081200000000", roles: ["owner"] } });
    expect(keep.status).toBe(403);
    expect((await owner(`/api/staff/${ownerStaff.id}`, { method: "PATCH", body: { phone: "081200000000", roles: ["owner"] } })).status).toBe(200);
    const revoke = await admin(`/api/staff/${ownerStaff.id}`, { method: "PATCH", body: { roles: ["admin"] } });
    expect(revoke.status).toBe(403);

    const created = await j(admin("/api/staff", { method: "POST", body: { name: "Teknisi Uji", roles: ["teknisi"] } }));
    const grant = await admin(`/api/staff/${created.id}`, { method: "PATCH", body: { roles: ["teknisi", "super_admin"] } });
    expect(grant.status).toBe(403);
    const byOwner = await owner(`/api/staff/${created.id}`, { method: "PATCH", body: { roles: ["teknisi", "super_admin"] } });
    expect(byOwner.status).toBe(200);
  });

  it("non-admin hanya melihat nama & role pegawai", async () => {
    const list = await j(teknisi("/api/staff"));
    expect(Object.keys(list[0]).sort()).toEqual(["id", "name", "roles"]);
  });
});

describe("topologi FTTH", () => {
  let areaId: string;
  let rkId: string;
  let odpId: string;

  it("OLT: kredensial tidak pernah dikirim balik", async () => {
    const res = await owner("/api/topology/olts", {
      method: "POST",
      body: { name: "OLT Uji", mgmtHost: "10.0.0.2", cliUsername: "zte", cliPassword: "rahasia", location: { lat: -6.175, lng: 106.827 } },
    });
    expect(res.status).toBe(201);
    const olt = await j(res);
    expect(olt.hasCliPassword).toBe(true);
    expect(JSON.stringify(olt)).not.toContain("rahasia");
    expect(olt).not.toHaveProperty("cliPasswordEnc");

    const pons = await j(owner(`/api/topology/olts/${olt.id}/pon-ports`, { method: "POST", body: { shelf: 1, slot: 1, ports: [1, 2] } }));
    expect(pons.map((p: { code: string }) => p.code)).toEqual(["1.1.1", "1.1.2"]);

    const area = await j(owner("/api/topology/areas", { method: "POST", body: { name: "Area Uji", shortCode: "tst", ponPortId: pons[0].id } }));
    expect(area.shortCode).toBe("TST");
    areaId = area.id;
  });

  it("RK: kode otomatis, 8 port, hanya RK 1..2, tidak boleh dobel", async () => {
    const res = await owner("/api/topology/rks", {
      method: "POST",
      body: { areaId, rkNo: 1, location: { lat: -6.1751, lng: 106.8272 }, inputPowerDbm: -3.5 },
    });
    expect(res.status).toBe(201);
    const rk = await j(res);
    expect(rk.code).toBe("TST 1.1.1.1");
    rkId = rk.id;

    expect((await owner("/api/topology/rks", { method: "POST", body: { areaId, rkNo: 3 } })).status).toBe(400);
    const dup = await owner("/api/topology/rks", { method: "POST", body: { areaId, rkNo: 1 } });
    expect(dup.status).toBe(409);
    expect((await j(dup)).error).toContain("RK dengan nomor ini sudah ada");
  });

  it("ODP: kode dari kode RK + port RK; port RK tidak bisa dipakai 2 ODP", async () => {
    const res = await owner("/api/topology/odps", {
      method: "POST",
      body: { rkId, rkPort: 3, location: { lat: -6.17533, lng: 106.82745 } },
    });
    expect(res.status).toBe(201);
    const odp = await j(res);
    expect(odp.code).toBe("TST 1.1.1.1.3");
    odpId = odp.id;

    const dup = await owner("/api/topology/odps", { method: "POST", body: { rkId, rkPort: 3 } });
    expect(dup.status).toBe(409);
  });

  it("area tidak bisa ganti singkatan setelah ada RK", async () => {
    const res = await owner(`/api/topology/areas/${areaId}`, { method: "PATCH", body: { shortCode: "TSX" } });
    expect(res.status).toBe(409);
  });

  it("pohon area, ODP tersedia, ODP terdekat", async () => {
    const tree = await j(owner(`/api/topology/areas/${areaId}/tree`));
    expect(tree.portCode).toBe("TST 1.1.1");
    expect(tree.rks).toHaveLength(1);
    expect(tree.rks[0].ports).toHaveLength(8);
    const port3 = tree.rks[0].ports.find((p: { portNo: number }) => p.portNo === 3);
    expect(port3.odp.code).toBe("TST 1.1.1.1.3");
    expect(port3.odp.ports).toHaveLength(8);
    expect(port3.odp.location.lat).toBeCloseTo(-6.17533, 6);

    const available = await j(owner(`/api/topology/odps/available?areaId=${areaId}`));
    expect(available).toHaveLength(1);
    expect(available[0].freePorts).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    const nearest = await j(owner("/api/topology/odps/nearest?lat=-6.1754&lng=106.8275"));
    expect(nearest[0].id).toBe(odpId);
    expect(nearest[0].distanceM).toBeLessThan(30);
    expect(nearest[0].freeCount).toBe(8);

    const areas = await j(owner("/api/topology/areas"));
    expect(areas[0]).toMatchObject({ portCode: "TST 1.1.1", rkCount: 1, odpCount: 1, customerCount: 0, capacity: 128 });
  });

  it("peta: GeoJSON berisi OLT, RK, ODP, dan garis RK->ODP", async () => {
    const fc = await j(owner("/api/map/features"));
    expect(fc.type).toBe("FeatureCollection");
    const kinds = fc.features.map((f: { properties: { kind: string } }) => f.properties.kind).sort();
    expect(kinds).toEqual(["link", "odp", "olt", "rk"]);
    const odp = fc.features.find((f: { properties: { kind: string } }) => f.properties.kind === "odp");
    expect(odp.geometry).toEqual({ type: "Point", coordinates: [106.82745, -6.17533] });
    expect(odp.properties).toMatchObject({ code: "TST 1.1.1.1.3", freeCount: 8, usedCount: 0 });

    const only = await j(owner("/api/map/features?layers=rks"));
    expect(only.features).toHaveLength(1);
    expect((await owner("/api/map/features?layers=salah")).status).toBe(400);
  });

  it("setiap perubahan tercatat di audit log", async () => {
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityType, "olt"));
    const create = logs.find((l) => l.action === "olt.create");
    expect(create?.actorLabel).toBe("Uji owner");
    expect(JSON.stringify(create?.after)).not.toContain("v1:"); // kredensial terenkripsi disensor
  });
});

describe("template pesan", () => {
  it("daftar template bawaan + pratinjau memakai data perusahaan", async () => {
    const list = await j(owner("/api/message-templates"));
    expect(list.length).toBeGreaterThanOrEqual(9);
    const preview = await j(owner("/api/message-templates/preview", { method: "POST", body: { body: "Halo {{nama}} dari {{nama_perusahaan}} {{tidak_ada}}" } }));
    expect(preview.text).toContain("OMVI NET");
    expect(preview.unknown).toEqual(["tidak_ada"]);
  });

  it("variabel typo ditolak; ubah lalu kembalikan ke bawaan", async () => {
    const bad = await owner("/api/message-templates/ISOLIR", { method: "PUT", body: { body: "Yth {{namaa}}" } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await j(bad))).toContain("{{namaa}}");

    const ok = await j(owner("/api/message-templates/ISOLIR", { method: "PUT", body: { body: "Yth {{nama}}, layanan diisolir." } }));
    expect(ok.isModified).toBe(true);
    expect(ok.usedVariables).toEqual(["nama"]);

    const reset = await j(owner("/api/message-templates/ISOLIR/reset", { method: "POST" }));
    expect(reset.isModified).toBe(false);
  });
});

describe("pengaturan & paket", () => {
  it("threshold redaman divalidasi urutannya", async () => {
    const bad = await owner("/api/settings/optical_thresholds", {
      method: "PUT",
      body: { rxWarnDbm: -28, rxCritDbm: -25, rxHighDbm: -8, baselineDropDb: 2 },
    });
    expect(bad.status).toBe(400);
    const ok = await owner("/api/settings/optical_thresholds", {
      method: "PUT",
      body: { rxWarnDbm: -24, rxCritDbm: -27, rxHighDbm: -8, baselineDropDb: 2 },
    });
    expect(ok.status).toBe(200);
    expect((await owner("/api/settings/kunci_asing", { method: "PUT", body: {} })).status).toBe(400);
  });

  it("5 paket dari sheet termasuk 100 Mbps", async () => {
    const pkgs = await j(owner("/api/packages"));
    expect(pkgs.map((p: { name: string; price: number }) => [p.name, p.price])).toEqual([
      ["7 Mbps", 100000],
      ["15 Mbps", 120000],
      ["30 Mbps", 150000],
      ["50 Mbps", 175000],
      ["100 Mbps", 250000],
    ]);
  });
});
