/**
 * Uji API pelanggan & layanan terhadap database uji `<db>_test`.
 * Data fiktif: email *@test.local, area "TSTM"/"TSTW", nomor 0812-0000-xxxx, titik sekitar Monas.
 * Topologi dibuat langsung lewat DB (bukan lewat API) dan titik lokasi dibersihkan di afterAll,
 * supaya tidak memengaruhi tes lain yang memakai database yang sama.
 */
import { addDays, buildOdpCode, buildRkCode, ODP_PORT_COUNT, RK_PORT_COUNT, todayLocal, type LatLng } from "@omvi/core";
import { eq, inArray } from "@omvi/db";
import {
  areas,
  attachments,
  customers,
  isolationEvents,
  odpPorts,
  odps,
  olts,
  onuDevices,
  ontModels,
  packages,
  payments,
  ponPorts,
  rkPorts,
  rks,
  staff,
  staffRoles,
  subscriptions,
  workOrders,
} from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { setPppoeMode } from "./pppoe-mode-helpers";
import { env, webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { createSecretBox } from "../src/lib/secrets";
import { createMemoryNetworkTransport, setNetworkJobTransport } from "../src/services/network-actions";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
// Respons JSON di tes cukup bertipe any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const PPPOE_PASSWORD = "RahasiaPPP-123";
const PPPOE_PASSWORD_2 = "GantiPPP-456";
const ONT_SECRET = "superadmin-contoh";
const NIK = "3507000000000001";

/** Semua respons dicatat untuk memastikan rahasia tidak pernah bocor. */
const responses: string[] = [];

async function makeUser(email: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji Pelanggan ${roles.join("+")}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password };
}

async function login(roles: StaffRole[]): Promise<Client> {
  const { email, password } = await makeUser(`pelanggan-${roles.join("-")}@test.local`, roles);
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
  return async (path, init = {}) => {
    const r = await app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    responses.push(`${init.method ?? "GET"} ${path} ${r.status} ${await r.clone().text()}`);
    return r;
  };
}

// ---------------------------------------------------------------------------
// Fixture topologi (fiktif)
// ---------------------------------------------------------------------------
interface OdpFixture {
  id: string;
  code: string;
  port: (n: number) => string;
}

async function makeRk(areaId: string, shortCode: string, ponCode: string) {
  const [rk] = await db.insert(rks).values({ areaId, rkNo: 1, code: buildRkCode(shortCode, ponCode, 1) }).returning();
  const ports = await db
    .insert(rkPorts)
    .values(Array.from({ length: RK_PORT_COUNT }, (_, i) => ({ rkId: rk!.id, portNo: i + 1 })))
    .returning();
  return { id: rk!.id, code: rk!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
}

async function makeOdp(
  rk: { code: string; port: (n: number) => string },
  rkPort: number,
  status: "active" | "planned",
  location?: LatLng,
): Promise<OdpFixture> {
  const [odp] = await db
    .insert(odps)
    .values({ rkPortId: rk.port(rkPort), code: buildOdpCode(rk.code, rkPort), status, location: location ?? null })
    .returning();
  const ports = await db
    .insert(odpPorts)
    .values(Array.from({ length: ODP_PORT_COUNT }, (_, i) => ({ odpId: odp!.id, portNo: i + 1 })))
    .returning();
  return { id: odp!.id, code: odp!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
}

let owner: Client;
let admin: Client;
let teknisi: Client;
let kasir: Client;
let noc: Client;
let sales: Client;
/** Pegawai tanpa role apa pun: tidak boleh membaca identitas pelanggan di peta. */
let norole: Client;

let areaM: string;
let areaW: string;
let pon137: string;
let odp3: OdpFixture; // TSTM 1.3.7.1.3 (punya titik lokasi)
let odp4: OdpFixture; // TSTM 1.3.7.1.4
let odp5: OdpFixture; // TSTM 1.3.7.1.5 (masih rencana)
let odpW: OdpFixture; // TSTW 1.3.12.1.1 (PON 2 digit)
let pkg15: string;
let pkg30: string;

const today = todayLocal();

beforeAll(async () => {
  await setPppoeMode("unique"); // perilaku password unik per layanan (mode bersama diuji di pppoe-shared.test.ts)
  [owner, admin, teknisi, kasir, noc, sales, norole] = await Promise.all([
    login(["owner"]),
    login(["admin"]),
    login(["teknisi"]),
    login(["kasir"]),
    login(["noc"]),
    login(["sales"]),
    login([]),
  ]);

  const [olt] = await db.insert(olts).values({ name: "OLT Contoh Pelanggan" }).returning();
  const pons = await db
    .insert(ponPorts)
    .values([
      { oltId: olt!.id, shelf: 1, slot: 3, port: 7, code: "1.3.7" },
      { oltId: olt!.id, shelf: 1, slot: 3, port: 12, code: "1.3.12" },
    ])
    .returning();
  pon137 = pons[0]!.id;
  const [m] = await db.insert(areas).values({ name: "Zona Uji Pelanggan", shortCode: "TSTM", ponPortId: pon137 }).returning();
  const [w] = await db.insert(areas).values({ name: "Zona Uji Pelanggan W", shortCode: "TSTW", ponPortId: pons[1]!.id }).returning();
  areaM = m!.id;
  areaW = w!.id;
  const rkM = await makeRk(areaM, "TSTM", "1.3.7");
  const rkW = await makeRk(areaW, "TSTW", "1.3.12");
  odp3 = await makeOdp(rkM, 3, "active", { lat: -6.179, lng: 106.83 });
  odp4 = await makeOdp(rkM, 4, "active");
  odp5 = await makeOdp(rkM, 5, "planned");
  odpW = await makeOdp(rkW, 1, "active");

  const pkgs = await db.select().from(packages).where(inArray(packages.name, ["15 Mbps", "30 Mbps"]));
  pkg15 = pkgs.find((p) => p.name === "15 Mbps")!.id;
  pkg30 = pkgs.find((p) => p.name === "30 Mbps")!.id;
});

afterAll(async () => {
  // Titik lokasi fixture dihapus supaya layer peta di tes lain tidak ikut berisi data ini
  const mine = await db
    .select({ id: customers.id })
    .from(customers)
    .where(inArray(customers.name, [...Object.values(NAMES)]));
  if (mine.length) await db.update(customers).set({ location: null }).where(inArray(customers.id, mine.map((c) => c.id)));
  if (odp3) await db.update(odps).set({ location: null }).where(eq(odps.id, odp3.id));
  await pool.end();
});

const NAMES = {
  c1: "Pelanggan Contoh Satu",
  c2: "Pelanggan Contoh Dua",
  c3: "Pelanggan Contoh Tiga",
  c4: "Kantor Desa Contoh",
  c5: "Pelanggan Contoh Lima",
  c6: "Pelanggan Contoh Enam",
} as const;

/** Body minimal pembuatan pelanggan. */
function newCustomer(name: string, odpPortId: string, extra: Record<string, unknown> = {}, sub: Record<string, unknown> = {}) {
  return { name, ...extra, subscription: { packageId: pkg15, odpPortId, ...sub } };
}

const ids: Record<string, { customerId: string; subscriptionId: string; code: string }> = {};

async function create(client: Client, body: unknown, key?: string) {
  const res = await client("/api/customers", { method: "POST", body });
  const data = await j(res);
  if (res.status === 201 && key) {
    ids[key] = { customerId: data.customer.id, subscriptionId: data.subscription.id, code: data.customer.code };
  }
  return { status: res.status, data };
}

// ---------------------------------------------------------------------------
describe("pelanggan: hak akses", () => {
  it("baca: admin, kasir, noc, teknisi, sales (keputusan owner); pegawai tanpa role ditolak", async () => {
    for (const client of [admin, kasir, noc, teknisi, sales, owner]) expect((await client("/api/customers")).status).toBe(200);
    expect((await norole("/api/customers")).status).toBe(403);
  });

  it("tulis hanya admin (owner/super_admin selalu boleh): teknisi, kasir, noc ditolak", async () => {
    const body = newCustomer("Ditolak", odp3.port(1));
    for (const client of [teknisi, kasir, noc, sales]) {
      expect((await client("/api/customers", { method: "POST", body })).status).toBe(403);
    }
    expect((await teknisi(`/api/customers/code-preview?odpPortId=${odp3.port(1)}`)).status).toBe(403);
  });
});

describe("pelanggan: ID & pembuatan", () => {
  it("pratinjau ID = angka kode ODP + port; port & ODP dicek", async () => {
    const p = await j(admin(`/api/customers/code-preview?odpPortId=${odp3.port(7)}`));
    expect(p).toMatchObject({
      code: "137137",
      strategy: "legacy-odp-port",
      collision: false,
      message: null,
      warnings: [],
      odpCode: "TSTM 1.3.7.1.3",
      portNo: 7,
      portFree: true,
      odpActive: true,
    });
    expect((await admin("/api/customers/code-preview?odpPortId=bukan-uuid")).status).toBe(400);
    expect((await admin("/api/customers/code-preview?odpPortId=00000000-0000-4000-8000-000000000000")).status).toBe(404);
  });

  it("peringatan strategi (PON 2 digit) ditampilkan di pratinjau & saat membuat", async () => {
    const p = await j(admin(`/api/customers/code-preview?odpPortId=${odpW.port(2)}`));
    expect(p.code).toBe("1312112");
    expect(p.warnings.join(" ")).toMatch(/ambigu/);

    const { status, data } = await create(admin, newCustomer(NAMES.c5, odpW.port(2), { phone: "0812-0000-0005" }), "c5");
    expect(status).toBe(201);
    expect(data.customer.code).toBe("1312112");
    expect(data.warnings.join(" ")).toMatch(/ambigu/);
  });

  it("buat pelanggan: ID dari server, username PPPoE = ID, password PPPoE terenkripsi", async () => {
    const { status, data } = await create(
      admin,
      newCustomer(
        NAMES.c1,
        odp3.port(7),
        {
          phone: "0812-0000-0001",
          address: "Jl. Contoh No. 1",
          location: { lat: -6.1791, lng: 106.8302 },
          locationRaw: "-6.1791, 106.8302",
          nik: "3507 0000 0000 0001",
          closingByLabel: "Admin",
          cashbackProgram: "Cashback Contoh",
        },
        { pppoePassword: PPPOE_PASSWORD },
      ),
      "c1",
    );
    expect(status).toBe(201);
    expect(data.customer).toMatchObject({ code: "137137", idStrategy: "legacy-odp-port", phone: "6281200000001", nik: NIK });
    expect(data.subscription).toMatchObject({
      status: "pending_install",
      pppoeUsername: "137137",
      hasPppoePassword: true,
      odpPortId: odp3.port(7),
      ponPortId: pon137,
      psbDate: null,
      nextDueDate: null,
    });
    expect(data.subscription).not.toHaveProperty("pppoePasswordEnc");
    expect(data.warnings).toEqual([]);

    const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, data.subscription.id));
    expect(row!.pppoePasswordEnc).toMatch(/^v1:/);
    expect(box.decrypt(row!.pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
  });

  it("validasi input ditolak dengan pesan per field", async () => {
    const cases: Array<[body: unknown, path: string]> = [
      [{ subscription: { packageId: pkg15, odpPortId: odp3.port(1) } }, "name"],
      [newCustomer("X", odp3.port(1), { phone: "12345" }), "phone"],
      [newCustomer("X", odp3.port(1), { nik: "123" }), "nik"],
      [{ name: "X", subscription: { packageId: pkg15 } }, "subscription.odpPortId"],
      [newCustomer("X", odp3.port(1), {}, { pppoeUsername: "ada spasi" }), "subscription.pppoeUsername"],
      [newCustomer("X", odp3.port(1), {}, { pppoePassword: "a b c d" }), "subscription.pppoePassword"],
      [newCustomer("X", odp3.port(1), {}, { status: "isolated" }), "subscription.status"],
      [newCustomer("X", odp3.port(1), { location: { lat: 200, lng: 106.8 } }), "location.lat"],
      [newCustomer("X", odp3.port(1), { manualCode: "ID baru" }), "manualCode"],
    ];
    for (const [body, path] of cases) {
      const res = await admin("/api/customers", { method: "POST", body });
      expect(res.status, path).toBe(400);
      const err = await j(res);
      expect(err.error).toBe("Data tidak valid");
      expect(err.issues.map((i: { path: string }) => i.path)).toContain(path);
    }
    const nik = await j(admin("/api/customers", { method: "POST", body: newCustomer("X", odp3.port(1), { nik: "123" }) }));
    expect(nik.issues[0].message).toBe("NIK harus 16 digit angka");
  });

  it("aturan bisnis: PSB masa depan, paket/port tidak ada, ODP belum aktif, ID manual hanya owner", async () => {
    const future = await create(admin, newCustomer("X", odp3.port(1), {}, { status: "active", psbDate: addDays(today, 1) }));
    expect(future.status).toBe(400);
    expect(future.data.error).toBe("Tanggal PSB tidak boleh di masa depan");

    const noPkg = await create(admin, { name: "X", subscription: { packageId: "00000000-0000-4000-8000-000000000000", odpPortId: odp3.port(1) } });
    expect(noPkg.status).toBe(400);
    expect(noPkg.data.error).toBe("Paket tidak ditemukan");

    const noPort = await create(admin, newCustomer("X", "00000000-0000-4000-8000-000000000000"));
    expect(noPort.status).toBe(404);

    const planned = await create(admin, newCustomer("X", odp5.port(1)));
    expect(planned.status).toBe(400);
    expect(planned.data.error).toContain("belum/tidak aktif");

    const manual = await create(admin, newCustomer("X", odp3.port(1), { manualCode: "TSTM-X1" }));
    expect(manual.status).toBe(403);

    // Semua penolakan di atas tidak meninggalkan data
    expect(await db.select().from(customers).where(eq(customers.name, "X"))).toEqual([]);
  });

  it("port yang sudah dipakai tidak bisa dipesan lagi (double booking)", async () => {
    const dup = await create(admin, newCustomer("Pelanggan Ganda", odp3.port(7)));
    expect(dup.status).toBe(409);
    expect(dup.data.error).toContain("sudah dipakai");
    const extra = await admin(`/api/customers/${ids.c1!.customerId}/subscriptions`, {
      method: "POST",
      body: { packageId: pkg15, odpPortId: odp3.port(7) },
    });
    expect(extra.status).toBe(409);
    expect(await db.select().from(customers).where(eq(customers.name, "Pelanggan Ganda"))).toEqual([]);
  });

  it("pelanggan lama bisa langsung aktif dengan tanggal PSB & jatuh tempo; fasum tanpa jatuh tempo", async () => {
    const soon = await create(
      admin,
      newCustomer(NAMES.c2, odp3.port(6), { phone: "0812-0000-0002" }, { status: "active", psbDate: addDays(today, -10), nextDueDate: addDays(today, 2) }),
      "c2",
    );
    expect(soon.status).toBe(201);
    expect(soon.data.subscription).toMatchObject({ status: "active", psbDate: addDays(today, -10), nextDueDate: addDays(today, 2) });
    expect(soon.data.subscription.activatedAt).toBeTruthy();

    const overdue = await create(
      admin,
      newCustomer(
        NAMES.c3,
        odp3.port(5),
        { phone: "0812-0000-0003", location: { lat: -6.1793, lng: 106.8304 } },
        { status: "active", psbDate: addDays(today, -40), nextDueDate: addDays(today, -1), packageId: pkg30 },
      ),
      "c3",
    );
    expect(overdue.status).toBe(201);

    const fasum = await create(
      admin,
      newCustomer(NAMES.c4, odp3.port(4), {}, { status: "active", isFasum: true, nextDueDate: addDays(today, 5) }),
      "c4",
    );
    expect(fasum.status).toBe(201);
    expect(fasum.data.subscription).toMatchObject({ status: "active", isFasum: true, psbDate: today, nextDueDate: null });

    // Jatuh tempo default = hari aktivasi + 30 hari
    const def = await create(admin, newCustomer("Pelanggan Contoh Default", odpW.port(3), {}, { status: "active" }), "def");
    expect(def.data.subscription.nextDueDate).toBe(addDays(today, 30));
  });
});

describe("pelanggan: daftar", () => {
  const list = async (qs: string) => j(admin(`/api/customers?${qs}`));

  it("baris berisi ringkasan layanan utama + status jatuh tempo", async () => {
    const data = await list(`areaId=${areaM}&sort=code&dir=asc`);
    expect(data.total).toBe(4);
    expect(data.today).toBe(today);
    expect(data.items.map((i: { code: string }) => i.code)).toEqual(["137134", "137135", "137136", "137137"]);
    const c3 = data.items.find((i: { code: string }) => i.code === "137135");
    expect(c3).toMatchObject({
      name: NAMES.c3,
      phone: "6281200000003",
      hasLocation: true,
      liveSubscriptionCount: 1,
      main: { status: "active", packageName: "30 Mbps", odpCode: "TSTM 1.3.7.1.3", odpPortNo: 5, areaName: "Zona Uji Pelanggan", dueState: "overdue" },
    });
    const states = Object.fromEntries(data.items.map((i: { code: string; main: { dueState: string } }) => [i.code, i.main.dueState]));
    expect(states).toEqual({ "137134": "fasum", "137135": "overdue", "137136": "soon", "137137": "none" });
  });

  it("filter status, jatuh tempo, fasum, area & ODP", async () => {
    const codes = async (qs: string) => (await list(`areaId=${areaM}&sort=code&dir=asc&${qs}`)).items.map((i: { code: string }) => i.code);
    expect(await codes("due=overdue")).toEqual(["137135"]);
    expect(await codes("due=soon")).toEqual(["137136"]);
    expect(await codes("fasum=1")).toEqual(["137134"]);
    expect(await codes("fasum=0")).toEqual(["137135", "137136", "137137"]);
    expect(await codes("status=pending_install")).toEqual(["137137"]);
    expect(await codes("status=terminated")).toEqual([]);
    expect(await codes(`odpId=${odp3.id}&status=active`)).toEqual(["137134", "137135", "137136"]);
    const w = await list(`areaId=${areaW}&sort=code&dir=asc`);
    expect(w.items.map((i: { code: string }) => i.code)).toEqual(["1312112", "1312113"]);
  });

  it("pencarian: ID, nama, HP (format bebas), username PPPoE; wildcard di-escape", async () => {
    const find = async (q: string) => (await list(`q=${encodeURIComponent(q)}`)).items.map((i: { code: string }) => i.code);
    expect(await find("Contoh Satu")).toEqual(["137137"]);
    expect(await find("contoh satu")).toEqual(["137137"]);
    expect(await find("0812-0000-0003")).toEqual(["137135"]);
    expect(await find("137136")).toEqual(["137136"]);
    expect(await find("Jl. Contoh No. 1")).toEqual(["137137"]);
    expect(await find("%")).toEqual([]);
  });

  it("paginasi (maks 100) & urutan", async () => {
    const p1 = await list(`areaId=${areaM}&sort=code&dir=desc&pageSize=3&page=1`);
    const p2 = await list(`areaId=${areaM}&sort=code&dir=desc&pageSize=3&page=2`);
    expect(p1).toMatchObject({ total: 4, page: 1, pageSize: 3 });
    expect(p1.items.map((i: { code: string }) => i.code)).toEqual(["137137", "137136", "137135"]);
    expect(p2.items.map((i: { code: string }) => i.code)).toEqual(["137134"]);
    const byDue = await list(`areaId=${areaM}&sort=nextDueDate&dir=asc`);
    expect(byDue.items.map((i: { code: string }) => i.code)).toEqual(["137135", "137136", "137134", "137137"]);

    expect((await admin("/api/customers?pageSize=101")).status).toBe(400);
    expect((await admin("/api/customers?sort=password")).status).toBe(400);
    expect((await admin("/api/customers?status=aktif")).status).toBe(400);
  });
});

describe("pelanggan: profil 360°", () => {
  beforeAll(async () => {
    const c1 = ids.c1!;
    // Data dari modul lain (kasir, WO, lampiran, aset ONT) disisipkan langsung: semuanya fiktif
    await db.insert(payments).values({
      code: "KW-TSTM-0001",
      customerId: c1.customerId,
      subscriptionId: c1.subscriptionId,
      amount: 120_000,
      method: "cash",
      source: "psb",
      cashierLabel: "Kasir Contoh",
      periodStart: today,
      periodEnd: addDays(today, 30),
    });
    await db.insert(workOrders).values({ code: "WO-TSTM-0001", type: "psb", title: "PSB Pelanggan Contoh", customerId: c1.customerId });
    await db.insert(attachments).values({ ownerType: "customer", ownerId: c1.customerId, kind: "foto_rumah", storageKey: "uji/contoh.jpg" });
    const [model] = await db.select().from(ontModels).where(eq(ontModels.prefix, "F609V3"));
    const [onu] = await db
      .insert(onuDevices)
      .values({
        assetCode: "F609V3-901",
        modelId: model!.id,
        gponSn: "ZTEG00000901",
        status: "installed",
        superadminUserEnc: box.encrypt(ONT_SECRET),
        superadminPassEnc: box.encrypt(`${ONT_SECRET}-pass`),
      })
      .returning();
    await db.update(subscriptions).set({ onuDeviceId: onu!.id, onuIndex: 5 }).where(eq(subscriptions.id, c1.subscriptionId));
  });

  it("admin melihat NIK, topologi lengkap, perangkat tanpa kredensial, tagihan, WO, lampiran, audit", async () => {
    const p = await j(admin(`/api/customers/${ids.c1!.customerId}`));
    expect(p.customer).toMatchObject({ code: "137137", name: NAMES.c1, nik: NIK, cashbackProgram: "Cashback Contoh", location: { lat: -6.1791, lng: 106.8302 } });
    expect(p.subscriptions).toHaveLength(1);
    const s = p.subscriptions[0];
    expect(s).toMatchObject({
      isMain: true,
      status: "pending_install",
      pppoeUsername: "137137",
      hasPppoePassword: true,
      dueState: "none",
      allowedTransitions: ["active", "terminated"],
      onuInterface: "gpon-onu_1/3/7:5",
      package: { name: "15 Mbps", price: 120000, mikrotikProfile: "15 Mbps" },
      topology: {
        areaName: "Zona Uji Pelanggan",
        areaShortCode: "TSTM",
        rkCode: "TSTM 1.3.7.1",
        odpCode: "TSTM 1.3.7.1.3",
        odpLocation: { lat: -6.179, lng: 106.83 },
        portNo: 7,
        ponCode: "1.3.7",
        oltName: "OLT Contoh Pelanggan",
        onuIndex: 5,
      },
      onu: { assetCode: "F609V3-901", gponSn: "ZTEG00000901", modelName: "ZTE F609 - V3", status: "installed", hasSuperadminCredentials: true },
    });
    expect(Object.keys(s.onu).sort()).toEqual(["assetCode", "gponSn", "hasSuperadminCredentials", "id", "modelName", "status"]);
    expect(p.payments).toHaveLength(1);
    expect(p.payments[0]).toMatchObject({ code: "KW-TSTM-0001", amount: 120000, cashierName: "Kasir Contoh" });
    expect(p.paymentSummary).toMatchObject({ count: 1, totalAmount: 120000 });
    expect(p.workOrders.map((w: { code: string }) => w.code)).toEqual(["WO-TSTM-0001"]);
    expect(p.attachments).toHaveLength(1);
    expect(p.attachments[0]).toMatchObject({ ownerType: "customer", kind: "foto_rumah", hasFile: true });
    expect(p.attachments[0]).not.toHaveProperty("storageKey");
    const actions = p.audit.map((a: { action: string }) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["customer.create", "subscription.create"]));
    const created = p.audit.find((a: { action: string }) => a.action === "customer.create");
    expect(created.after.nik).toBe(NIK);
  });

  it("NIK hanya untuk owner/super_admin/admin/kasir; teknisi, noc, sales menerima null (juga di riwayat audit)", async () => {
    // kasir ikut berhak melihat NIK (keputusan owner 14 Des 2026)
    const asKasir = await j(kasir(`/api/customers/${ids.c1!.customerId}`));
    expect(asKasir.customer.nik).toBe(NIK);
    expect(asKasir.audit.find((a: { action: string }) => a.action === "customer.create").after.nik).toBe(NIK);
    for (const client of [teknisi, noc, sales]) {
      const res = await client(`/api/customers/${ids.c1!.customerId}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(NIK);
      const p = JSON.parse(text);
      expect(p.customer.nik).toBeNull();
      // sales tidak menerima riwayat audit sama sekali
      if (client === sales) expect(p.audit).toEqual([]);
      else expect(p.audit.find((a: { action: string }) => a.action === "customer.create").after.nik).toBeNull();
    }
    expect((await j(owner(`/api/customers/${ids.c1!.customerId}`))).customer.nik).toBe(NIK);
    expect((await norole(`/api/customers/${ids.c1!.customerId}`)).status).toBe(403);
  });

  it("link lampiran KTP hanya untuk admin & kasir; link non-http dibuang", async () => {
    const KTP_URL = "https://example.com/ktp-uji.jpg";
    const rows = await db
      .insert(attachments)
      .values([
        { ownerType: "customer", ownerId: ids.c1!.customerId, kind: "ktp", externalUrl: KTP_URL },
        { ownerType: "customer", ownerId: ids.c1!.customerId, kind: "house", externalUrl: "javascript:alert(1)" },
        // Foto layanan hasil migrasi spreadsheet: aturan lampiran layanan (bukan data sensitif)
        { ownerType: "subscription", ownerId: ids.c1!.subscriptionId, kind: "cable_route", externalUrl: "https://example.com/jalur-uji.jpg" },
      ])
      .returning();
    try {
      const find = (p: { attachments: { id: string; externalUrl: string | null }[] }, id: string) => p.attachments.find((a) => a.id === id);
      const asAdmin = await j(admin(`/api/customers/${ids.c1!.customerId}`));
      expect(find(asAdmin, rows[0]!.id)?.externalUrl).toBe(KTP_URL);
      expect(find(asAdmin, rows[1]!.id)?.externalUrl).toBeNull();
      expect(find(await j(kasir(`/api/customers/${ids.c1!.customerId}`)), rows[0]!.id)?.externalUrl).toBe(KTP_URL);
      for (const client of [teknisi, noc]) {
        const res = await client(`/api/customers/${ids.c1!.customerId}`);
        const text = await res.text();
        expect(text).not.toContain(KTP_URL);
        expect(find(JSON.parse(text), rows[0]!.id)).toMatchObject({ kind: "ktp", externalUrl: null });
        expect(find(JSON.parse(text), rows[2]!.id)).toMatchObject({ ownerType: "subscription", externalUrl: "https://example.com/jalur-uji.jpg" });
      }
    } finally {
      await db.delete(attachments).where(inArray(attachments.id, rows.map((r) => r.id)));
    }
  });

  it("404 / 400 untuk ID yang tidak ada atau tidak valid", async () => {
    expect((await admin("/api/customers/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await admin("/api/customers/bukan-uuid")).status).toBe(400);
  });
});

describe("pelanggan: ubah data", () => {
  it("ID pelanggan tidak bisa diubah", async () => {
    const res = await admin(`/api/customers/${ids.c1!.customerId}`, { method: "PATCH", body: { code: "999999" } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await j(res))).toContain("ID pelanggan tidak bisa diubah");
  });

  it("admin mengubah data (HP dinormalkan); teknisi ditolak; tercatat di audit", async () => {
    const res = await admin(`/api/customers/${ids.c1!.customerId}`, {
      method: "PATCH",
      body: { address: "Jl. Contoh No. 2", phone: "+62 812-0000-0011", notes: "" },
    });
    expect(res.status).toBe(200);
    const c = await j(res);
    expect(c).toMatchObject({ code: "137137", address: "Jl. Contoh No. 2", phone: "6281200000011", notes: null, nik: NIK });
    expect((await admin(`/api/customers/${ids.c1!.customerId}`, { method: "PATCH", body: { phone: "123" } })).status).toBe(400);
    expect((await admin(`/api/customers/${ids.c1!.customerId}`, { method: "PATCH", body: {} })).status).toBe(200);
    expect((await teknisi(`/api/customers/${ids.c1!.customerId}`, { method: "PATCH", body: { notes: "x" } })).status).toBe(403);
    expect((await admin("/api/customers/00000000-0000-4000-8000-000000000000", { method: "PATCH", body: { notes: "x" } })).status).toBe(404);

    const p = await j(admin(`/api/customers/${ids.c1!.customerId}`));
    const upd = p.audit.find((a: { action: string }) => a.action === "customer.update");
    expect(upd.before.address).toBe("Jl. Contoh No. 1");
    expect(upd.after.address).toBe("Jl. Contoh No. 2");
  });
});

describe("layanan: status, paket, password PPPoE", () => {
  const patch = (id: string, body: unknown, client: Client = admin) => client(`/api/subscriptions/${id}`, { method: "PATCH", body });
  // Aksi router dicatat di memori (tidak ada Valkey/MikroTik yang disentuh)
  const network = createMemoryNetworkTransport();
  beforeAll(() => {
    setNetworkJobTransport(network);
  });
  afterAll(() => {
    setNetworkJobTransport(null);
  });

  it("aktivasi dari menunggu pasang: tanggal PSB hari ini, jatuh tempo +30 hari", async () => {
    const res = await patch(ids.c1!.subscriptionId, { status: "active" });
    expect(res.status).toBe(200);
    const s = await j(res);
    expect(s).toMatchObject({ status: "active", psbDate: today, nextDueDate: addDays(today, 30), hasPppoePassword: true });
    expect(s.activatedAt).toBeTruthy();
    expect(s).not.toHaveProperty("pppoePasswordEnc");
  });

  it("isolir & buka isolir manual mengantrekan aksi router (riwayat isolir ditulis worker)", async () => {
    network.jobs.length = 0;
    const iso = await j(patch(ids.c1!.subscriptionId, { status: "isolated", reason: "Uji isolir" }));
    expect(iso).toMatchObject({ status: "isolated", isolatedSince: today });
    const restore = await j(patch(ids.c1!.subscriptionId, { status: "active" }));
    expect(restore).toMatchObject({ status: "active", isolatedSince: null });

    expect(network.jobs.map((x) => [x.action, x.subscriptionId, x.reason])).toEqual([
      ["isolate", ids.c1!.subscriptionId, "manual"],
      ["restore", ids.c1!.subscriptionId, "manual"],
    ]);
    expect(network.jobs[0]!.actorUserId).toBeTruthy();
    // Tidak ada lagi baris "skipped": hasil aksi (dry-run / ok / gagal) dicatat worker
    const events = await db.select().from(isolationEvents).where(eq(isolationEvents.subscriptionId, ids.c1!.subscriptionId));
    expect(events).toEqual([]);
  });

  it("isolir -> ditangguhkan -> aktif: tanggal isolir dihapus & riwayat ditutup; isolir berikutnya mulai hari ini", async () => {
    const id = ids.def!.subscriptionId;
    expect(await j(patch(id, { status: "isolated" }))).toMatchObject({ status: "isolated", isolatedSince: today });
    expect(await j(patch(id, { status: "suspended" }))).toMatchObject({ status: "suspended", isolatedSince: null });
    expect(await j(patch(id, { status: "active" }))).toMatchObject({ status: "active", isolatedSince: null });
    // Ditangguhkan menonaktifkan secret; aktif kembali menyinkronkan secret (bukan buka isolir)
    expect(network.jobs.filter((x) => x.subscriptionId === id).map((x) => x.action)).toEqual(["isolate", "disable_secret", "sync_secret"]);

    // Sisa tanggal isolir lama (mis. data lama) tidak dipakai ulang saat diisolir lagi
    await db.update(subscriptions).set({ isolatedSince: addDays(today, -60) }).where(eq(subscriptions.id, id));
    expect(await j(patch(id, { status: "isolated" }))).toMatchObject({ status: "isolated", isolatedSince: today });
    expect(await j(patch(id, { status: "active" }))).toMatchObject({ status: "active", isolatedSince: null });
  });

  it("transisi tidak sah ditolak; berhenti wajib alasan; teknisi tidak bisa mengubah", async () => {
    const back = await patch(ids.c1!.subscriptionId, { status: "pending_install" });
    expect(back.status).toBe(400);
    expect((await j(back)).error).toBe("Status tidak bisa diubah dari Aktif ke Menunggu pasang");
    const noReason = await patch(ids.c1!.subscriptionId, { status: "terminated" });
    expect(noReason.status).toBe(400);
    expect((await j(noReason)).error).toBe("Alasan berhenti wajib diisi");
    expect((await patch(ids.c1!.subscriptionId, {})).status).toBe(400);
    expect((await patch(ids.c1!.subscriptionId, { status: "isolated" }, teknisi)).status).toBe(403);
    expect((await patch("00000000-0000-4000-8000-000000000000", { status: "isolated" })).status).toBe(404);
  });

  it("ganti paket & fasum (fasum menghapus jatuh tempo)", async () => {
    const changed = await j(patch(ids.c3!.subscriptionId, { packageId: pkg15 }));
    expect(changed.packageId).toBe(pkg15);
    const bad = await patch(ids.c3!.subscriptionId, { packageId: "00000000-0000-4000-8000-000000000000" });
    expect(bad.status).toBe(400);
    expect((await j(bad)).error).toBe("Paket tidak ditemukan");

    const fasum = await j(patch(ids.c3!.subscriptionId, { isFasum: true }));
    expect(fasum).toMatchObject({ isFasum: true, nextDueDate: null });
    const billed = await j(patch(ids.c3!.subscriptionId, { isFasum: false, nextDueDate: addDays(today, 7) }));
    expect(billed).toMatchObject({ isFasum: false, nextDueDate: addDays(today, 7) });
  });

  it("fasum -> ditangguhkan -> bukan fasum -> aktif: jatuh tempo diisi (terpisah maupun sekaligus)", async () => {
    const id = ids.c4!.subscriptionId;
    expect(await j(patch(id, { status: "suspended" }))).toMatchObject({ status: "suspended", isFasum: true, nextDueDate: null });
    // Status belum ditagih: jatuh tempo belum diisi saat fasum dimatikan
    expect(await j(patch(id, { isFasum: false }))).toMatchObject({ status: "suspended", isFasum: false, nextDueDate: null });
    expect(await j(patch(id, { status: "active" }))).toMatchObject({ status: "active", isFasum: false, nextDueDate: addDays(today, 30) });
    const p = await j(admin(`/api/customers/${ids.c4!.customerId}`));
    expect(p.subscriptions[0]).toMatchObject({ nextDueDate: addDays(today, 30), dueState: "ok" });

    // Sekaligus dalam satu permintaan, dengan jatuh tempo manual
    expect(await j(patch(id, { isFasum: true }))).toMatchObject({ isFasum: true, nextDueDate: null });
    expect((await patch(id, { status: "suspended" })).status).toBe(200);
    const both = await j(patch(id, { isFasum: false, status: "active", nextDueDate: addDays(today, 10) }));
    expect(both).toMatchObject({ status: "active", isFasum: false, nextDueDate: addDays(today, 10) });

    // Kembalikan fixture: fasum aktif tanpa jatuh tempo
    expect(await j(patch(id, { isFasum: true }))).toMatchObject({ status: "active", isFasum: true, nextDueDate: null });
  });

  it("password PPPoE manual (hanya owner/super_admin): set, ganti, hapus; tidak pernah dikirim balik", async () => {
    const url = `/api/subscriptions/${ids.c1!.subscriptionId}/pppoe-password`;
    const res = await owner(url, { method: "PUT", body: { password: PPPOE_PASSWORD_2 } });
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ id: ids.c1!.subscriptionId, pppoeUsername: "137137", hasPppoePassword: true });
    const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, ids.c1!.subscriptionId));
    expect(box.decrypt(row!.pppoePasswordEnc!)).toBe(PPPOE_PASSWORD_2);

    expect((await owner(url, { method: "PUT", body: { password: "abc" } })).status).toBe(400);
    expect((await owner(url, { method: "PUT", body: {} })).status).toBe(400);
    // admin memakai "buat ulang password", bukan menimpa manual
    for (const client of [admin, kasir, noc, teknisi, sales]) {
      expect((await client(url, { method: "PUT", body: { password: PPPOE_PASSWORD_2 } })).status).toBe(403);
    }

    const c5url = `/api/subscriptions/${ids.c5!.subscriptionId}/pppoe-password`;
    expect((await j(owner(c5url, { method: "PUT", body: { password: PPPOE_PASSWORD } }))).hasPppoePassword).toBe(true);
    expect((await j(owner(c5url, { method: "PUT", body: { password: null } }))).hasPppoePassword).toBe(false);

    const p = await j(admin(`/api/customers/${ids.c1!.customerId}`));
    expect(p.audit.find((a: { action: string }) => a.action === "subscription.pppoe_password").after).toMatchObject({
      hasPppoePassword: true,
      pppoeUsername: "137137",
    });
  });
});

describe("layanan: pindah port & ID tidak pernah dipakai ulang", () => {
  it("pindah port: ID pelanggan, username PPPoE & nomor ONU (PON sama) tetap", async () => {
    const res = await admin(`/api/subscriptions/${ids.c1!.subscriptionId}/move-port`, {
      method: "POST",
      body: { odpPortId: odp4.port(1), reason: "Pindah tiang" },
    });
    expect(res.status).toBe(200);
    const s = await j(res);
    expect(s).toMatchObject({ odpPortId: odp4.port(1), pppoeUsername: "137137", onuIndex: 5, ponPortId: pon137, warnings: [] });
    const [c] = await db.select().from(customers).where(eq(customers.id, ids.c1!.customerId));
    expect(c!.code).toBe("137137");

    const p = await j(admin(`/api/customers/${ids.c1!.customerId}`));
    expect(p.subscriptions[0].topology).toMatchObject({ odpCode: "TSTM 1.3.7.1.4", portNo: 1 });
    const moved = p.audit.find((a: { action: string }) => a.action === "subscription.move_port");
    expect(moved.before).toMatchObject({ odpCode: "TSTM 1.3.7.1.3", portNo: 7 });
    expect(moved.after).toMatchObject({ odpCode: "TSTM 1.3.7.1.4", portNo: 1, reason: "Pindah tiang" });
  });

  it("pindah ke port terpakai / port yang sama / ODP rencana ditolak", async () => {
    const url = `/api/subscriptions/${ids.c1!.subscriptionId}/move-port`;
    const used = await admin(url, { method: "POST", body: { odpPortId: odp3.port(6) } });
    expect(used.status).toBe(409);
    expect((await j(used)).error).toContain("sudah dipakai");
    expect((await admin(url, { method: "POST", body: { odpPortId: odp4.port(1) } })).status).toBe(400);
    expect((await admin(url, { method: "POST", body: { odpPortId: odp5.port(1) } })).status).toBe(400);
    expect((await teknisi(url, { method: "POST", body: { odpPortId: odp4.port(2) } })).status).toBe(403);
  });

  it("pindah ke PON lain: nomor ONU dikosongkan + peringatan", async () => {
    await db.update(subscriptions).set({ onuIndex: 9 }).where(eq(subscriptions.id, ids.c5!.subscriptionId));
    const s = await j(admin(`/api/subscriptions/${ids.c5!.subscriptionId}/move-port`, { method: "POST", body: { odpPortId: odp4.port(5) } }));
    expect(s).toMatchObject({ ponPortId: pon137, onuIndex: null });
    expect(s.warnings.join(" ")).toContain("daftarkan ulang ONU");
    const [c] = await db.select().from(customers).where(eq(customers.id, ids.c5!.customerId));
    expect(c!.code).toBe("1312112");
  });

  it("port lama bebas tetapi ID lamanya tidak diterbitkan ulang; owner bisa memakai ID manual", async () => {
    const p = await j(admin(`/api/customers/code-preview?odpPortId=${odp3.port(7)}`));
    expect(p).toMatchObject({ code: "137137", collision: true, portFree: true });
    expect(p.message).toContain("sudah pernah dipakai");

    const again = await create(admin, newCustomer(NAMES.c6, odp3.port(7)));
    expect(again.status).toBe(409);
    expect(again.data.error).toContain("sudah pernah dipakai");

    const taken = await create(owner, newCustomer(NAMES.c6, odp3.port(7), { manualCode: "137137" }));
    expect(taken.status).toBe(409);
    const manual = await create(owner, newCustomer(NAMES.c6, odp3.port(7), { manualCode: "TSTM-B1" }), "c6");
    expect(manual.status).toBe(201);
    expect(manual.data.customer).toMatchObject({ code: "TSTM-B1", idStrategy: "manual" });
    expect(manual.data.subscription.pppoeUsername).toBe("TSTM-B1");
    // Beda huruf besar/kecil tetap dianggap sama
    const lower = await create(owner, newCustomer("Pelanggan Contoh Tujuh", odp4.port(8), { manualCode: "tstm-b1" }));
    expect(lower.status).toBe(409);
  });

  it("berhenti: port & username dilepas, ID tetap tidak pernah dipakai ulang", async () => {
    const res = await admin(`/api/subscriptions/${ids.c2!.subscriptionId}`, {
      method: "PATCH",
      body: { status: "terminated", reason: "Pindah rumah" },
    });
    expect(res.status).toBe(200);
    const s = await j(res);
    expect(s).toMatchObject({ status: "terminated", terminationReason: "Pindah rumah" });
    expect(s.terminatedAt).toBeTruthy();

    const preview = await j(admin(`/api/customers/code-preview?odpPortId=${odp3.port(6)}`));
    expect(preview).toMatchObject({ code: "137136", collision: true, portFree: true });
    expect((await create(admin, newCustomer("Pelanggan Contoh Delapan", odp3.port(6)))).status).toBe(409);

    // Layanan yang sudah berhenti final
    const url = `/api/subscriptions/${ids.c2!.subscriptionId}`;
    const revive = await admin(url, { method: "PATCH", body: { status: "active" } });
    expect(revive.status).toBe(400);
    expect((await j(revive)).error).toContain("sudah berhenti");
    expect((await admin(url, { method: "PATCH", body: { packageId: pkg30 } })).status).toBe(409);
    expect((await admin(`${url}/move-port`, { method: "POST", body: { odpPortId: odp4.port(6) } })).status).toBe(409);
    expect((await owner(`${url}/pppoe-password`, { method: "PUT", body: { password: PPPOE_PASSWORD } })).status).toBe(409);

    // Daftar: pelanggan tanpa layanan hidup tampil sebagai berhenti
    const list = await j(admin(`/api/customers?areaId=${areaM}&status=terminated`));
    expect(list.items.map((i: { code: string }) => i.code)).toEqual(["137136"]);
  });

  it("berlangganan lagi / layanan tambahan: ID tetap, username default ID atau <ID>-2", async () => {
    const back = await admin(`/api/customers/${ids.c2!.customerId}/subscriptions`, {
      method: "POST",
      body: { packageId: pkg30, odpPortId: odp4.port(2) },
    });
    expect(back.status).toBe(201);
    expect(await j(back)).toMatchObject({ pppoeUsername: "137136", status: "pending_install" });

    const extra = await admin(`/api/customers/${ids.c1!.customerId}/subscriptions`, {
      method: "POST",
      body: { packageId: pkg15, odpPortId: odp4.port(3), pppoePassword: PPPOE_PASSWORD },
    });
    expect(extra.status).toBe(201);
    expect(await j(extra)).toMatchObject({ pppoeUsername: "137137-2", hasPppoePassword: true });

    const dupUser = await admin(`/api/customers/${ids.c1!.customerId}/subscriptions`, {
      method: "POST",
      body: { packageId: pkg15, odpPortId: odp4.port(4), pppoeUsername: "137137" },
    });
    expect(dupUser.status).toBe(409);
    expect((await j(dupUser)).error).toContain("Username PPPoE");

    const p = await j(admin(`/api/customers/${ids.c1!.customerId}`));
    expect(p.customer.code).toBe("137137");
    expect(p.subscriptions.map((s: { pppoeUsername: string; isMain: boolean }) => [s.pppoeUsername, s.isMain])).toEqual([
      ["137137", true],
      ["137137-2", false],
    ]);
    expect((await teknisi(`/api/customers/${ids.c1!.customerId}/subscriptions`, { method: "POST", body: {} })).status).toBe(403);
  });
});

describe("layanan: pemesanan port bersamaan", () => {
  it("dua permintaan serentak untuk port yang sama: satu berhasil, satu ditolak dengan pesan ramah", async () => {
    const names = ["Pelanggan Contoh Serentak A", "Pelanggan Contoh Serentak B"];
    const results = await Promise.all(names.map((n) => create(admin, newCustomer(n, odp4.port(7)))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const rejected = results.find((r) => r.status === 409)!;
    // Bergantung urutan: ditolak oleh pengecekan port, pratinjau ID, unique index port
    // (subscriptions_odp_port_live) atau unique ID (customers_code_unique); semuanya pesan ramah
    expect(rejected.data.error).toMatch(/sudah (pernah )?dipakai/);
    const rows = await db.select({ id: customers.id }).from(customers).where(inArray(customers.name, names));
    expect(rows).toHaveLength(1);
    const live = await db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.odpPortId, odp4.port(7)));
    expect(live).toHaveLength(1);
  });
});

describe("peta: layer pelanggan", () => {
  it("warna status, ODP & port, garis ODP -> rumah hanya bila keduanya punya titik", async () => {
    const fc = await j(admin("/api/map/features?layers=customers,links"));
    const feature = (id: string) =>
      fc.features.find((f: { properties: { kind: string; id: string } }) => f.properties.kind === "customer" && f.properties.id === id);
    const link = (id: string) =>
      fc.features.find((f: { properties: { kind: string; level: string; toId: string } }) => f.properties.level === "odp-customer" && f.properties.toId === id);

    expect(feature(ids.c3!.customerId).properties).toMatchObject({
      code: "137135",
      status: "active",
      isFasum: false,
      odpCode: "TSTM 1.3.7.1.3",
      odpPort: 5,
      nextDueDate: addDays(today, 7),
    });
    expect(link(ids.c3!.customerId).geometry.coordinates).toEqual([
      [106.83, -6.179],
      [106.8304, -6.1793],
    ]);
    // Pelanggan 1 pindah ke ODP tanpa titik: rumah tetap tampil, garisnya tidak
    expect(feature(ids.c1!.customerId).properties).toMatchObject({ status: "active", odpCode: "TSTM 1.3.7.1.4", odpPort: 1 });
    expect(link(ids.c1!.customerId)).toBeUndefined();
  });

  it("sales ikut melihat identitas pelanggan di peta (keputusan owner 14 Des 2026)", async () => {
    const fc = await j(sales("/api/map/features?layers=customers"));
    const c3 = fc.features.find((f: { properties: { id: string } }) => f.properties.id === ids.c3!.customerId);
    expect(c3.properties).toMatchObject({ kind: "customer", code: ids.c3!.code, name: NAMES.c3, status: "active", odpCode: "TSTM 1.3.7.1.3", odpPort: 5 });
  });

  it("pegawai tanpa role hanya melihat titik, status & ODP tanpa identitas", async () => {
    const fc = await j(norole("/api/map/features?layers=customers"));
    const c3 = fc.features.find((f: { properties: { id: string } }) => f.properties.id === ids.c3!.customerId);
    expect(c3.properties).toMatchObject({
      kind: "customer",
      code: null,
      name: null,
      packageName: null,
      nextDueDate: null,
      status: "active",
      odpCode: "TSTM 1.3.7.1.3",
      odpPort: 5,
    });
    expect(JSON.stringify(fc)).not.toContain(NAMES.c3);
  });
});

describe("keamanan respons", () => {
  it("password PPPoE & kredensial ONT tidak pernah muncul di respons mana pun", () => {
    expect(responses.length).toBeGreaterThan(50);
    for (const r of responses) {
      expect(r).not.toContain(PPPOE_PASSWORD);
      expect(r).not.toContain(PPPOE_PASSWORD_2);
      expect(r).not.toContain(ONT_SECRET);
      expect(r).not.toMatch(/v1:[\w-]+:[\w-]+:/);
      expect(r).not.toContain("pppoePasswordEnc");
      expect(r).not.toContain("superadminPassEnc");
    }
  });

  it("isolasi data uji: pelanggan fiktif tersimpan dengan ID yang diterbitkan server", async () => {
    const rows = await db
      .select({ code: customers.code })
      .from(customers)
      .where(inArray(customers.name, [NAMES.c1, NAMES.c2, NAMES.c3, NAMES.c4]));
    expect(rows.map((r) => r.code).sort()).toEqual(["137134", "137135", "137136", "137137"]);
  });
});
