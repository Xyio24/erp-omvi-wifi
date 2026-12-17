/**
 * Uji keputusan owner 14 Des 2026: hak akses pelanggan (sales baca, NIK/KTP admin+kasir), password PPPoE
 * buatan sistem (buat ulang, buka + audit), tunda isolir, mode isolir, dan pengaturan provisioning/SSID.
 * Data fiktif: email *@test.local, area "TSTD", nomor 0812-0000-xxxx, titik sekitar Monas.
 */
import { addDays, buildOdpCode, buildRkCode, looksGeneratedPppoePassword, ODP_PORT_COUNT, RK_PORT_COUNT, todayLocal } from "@omvi/core";
import { eq, inArray } from "@omvi/db";
import { areas, attachments, auditLogs, customers, odpPorts, odps, olts, packages, ponPorts, rkPorts, rks, settings, staff, staffRoles, subscriptions } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { setPppoeMode } from "./pppoe-mode-helpers";
import { env, webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { createSecretBox } from "../src/lib/secrets";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

const NIK = "3507000000000002";
const KTP_URL = "https://example.com/ktp-keputusan.jpg";
const MANUAL_PASSWORD = "ManualUji-789";
const today = todayLocal();

/** Respons selain endpoint reveal dicatat untuk memastikan password tidak pernah bocor. */
const responses: string[] = [];

async function login(roles: StaffRole[], label = roles.join("-") || "tanpa-role"): Promise<Client> {
  const email = `keputusan-${label}@test.local`;
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji Keputusan ${label}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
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
    if (!path.endsWith("/reveal")) responses.push(`${init.method ?? "GET"} ${path} ${r.status} ${await r.clone().text()}`);
    return r;
  };
}

let owner: Client;
let superAdmin: Client;
let admin: Client;
let kasir: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let norole: Client;
const ALL_ROLES = () => ({ owner, superAdmin, admin, kasir, noc, teknisi, sales });

let odpId: string;
let odpCode: string;
let portIds: string[] = [];
let pkg15: string;

const ids: Record<string, { customerId: string; subscriptionId: string; code: string }> = {};
const NAMES = { a: "Pelanggan Keputusan Satu", b: "Pelanggan Keputusan Dua", c: "Pelanggan Keputusan Tiga", d: "Kantor Keputusan Fasum" } as const;

async function create(client: Client, name: string, port: number, key: string, extra: Record<string, unknown> = {}, sub: Record<string, unknown> = {}) {
  const res = await client("/api/customers", {
    method: "POST",
    body: { name, ...extra, subscription: { packageId: pkg15, odpPortId: portIds[port - 1], ...sub } },
  });
  const data = await j(res);
  if (res.status === 201) ids[key] = { customerId: data.customer.id, subscriptionId: data.subscription.id, code: data.customer.code };
  return { status: res.status, data };
}

const subRow = async (key: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, ids[key]!.subscriptionId)))[0]!;
const activate = (key: string) => admin(`/api/subscriptions/${ids[key]!.subscriptionId}`, { method: "PATCH", body: { status: "active" } });

let savedSettings: { key: string; value: unknown }[] = [];

beforeAll(async () => {
  await setPppoeMode("unique"); // perilaku password unik per layanan (mode bersama diuji di pppoe-shared.test.ts)
  [owner, superAdmin, admin, kasir, noc, teknisi, sales, norole] = await Promise.all([
    login(["owner"]),
    login(["super_admin"]),
    login(["admin"]),
    login(["kasir"]),
    login(["noc"]),
    login(["teknisi"]),
    login(["sales"]),
    login([]),
  ]);
  savedSettings = await db.select({ key: settings.key, value: settings.value }).from(settings).where(inArray(settings.key, ["isolation", "company", "provisioning"]));

  const [olt] = await db.insert(olts).values({ name: "OLT Contoh Keputusan" }).returning();
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 5, port: 3, code: "1.5.3" }).returning();
  const [area] = await db.insert(areas).values({ name: "Zona Uji Keputusan", shortCode: "TSTD", ponPortId: pon!.id }).returning();
  const [rk] = await db.insert(rks).values({ areaId: area!.id, rkNo: 1, code: buildRkCode("TSTD", "1.5.3", 1) }).returning();
  const rkPortRows = await db
    .insert(rkPorts)
    .values(Array.from({ length: RK_PORT_COUNT }, (_, i) => ({ rkId: rk!.id, portNo: i + 1 })))
    .returning();
  const [odp] = await db
    .insert(odps)
    .values({ rkPortId: rkPortRows.find((p) => p.portNo === 3)!.id, code: buildOdpCode(rk!.code, 3), status: "active", location: { lat: -6.1751, lng: 106.8272 } })
    .returning();
  odpId = odp!.id;
  odpCode = odp!.code;
  const ports = await db
    .insert(odpPorts)
    .values(Array.from({ length: ODP_PORT_COUNT }, (_, i) => ({ odpId: odp!.id, portNo: i + 1 })))
    .returning();
  portIds = [...ports].sort((a, b) => a.portNo - b.portNo).map((p) => p.id);
  const [pkg] = await db.select().from(packages).where(eq(packages.name, "15 Mbps"));
  pkg15 = pkg!.id;
});

afterAll(async () => {
  // Kembalikan pengaturan yang diubah tes, dan hapus titik lokasi fixture dari layer peta
  for (const s of savedSettings) await db.update(settings).set({ value: s.value }).where(eq(settings.key, s.key));
  await db.update(odps).set({ location: null }).where(eq(odps.id, odpId));
  await db.update(customers).set({ location: null }).where(inArray(customers.id, Object.values(ids).map((i) => i.customerId)));
  await pool.end();
});

// ---------------------------------------------------------------------------
describe("hak akses: sales membaca, NIK & KTP untuk admin + kasir", () => {
  it("pembuatan pelanggan (password otomatis) oleh admin; NIK ikut tersimpan", async () => {
    const a = await create(admin, NAMES.a, 1, "a", { phone: "0812-0000-0101", nik: NIK, location: { lat: -6.1752, lng: 106.8273 } });
    expect(a.status).toBe(201);
    expect(a.data.customer.code).toBe("153131");
    expect((await create(admin, NAMES.b, 2, "b", { phone: "0812-0000-0102" })).status).toBe(201);
  });

  it("tulis: hanya admin/owner/super_admin; sales, kasir, noc, teknisi, tanpa role ditolak", async () => {
    const body = { name: "Ditolak Keputusan", subscription: { packageId: pkg15, odpPortId: portIds[9] } };
    for (const client of [sales, kasir, noc, teknisi, norole]) {
      expect((await client("/api/customers", { method: "POST", body })).status).toBe(403);
      expect((await client(`/api/customers/${ids.a!.customerId}`, { method: "PATCH", body: { name: "Ubah" } })).status).toBe(403);
      expect((await client(`/api/customers/${ids.a!.customerId}/subscriptions`, { method: "POST", body: body.subscription })).status).toBe(403);
      expect((await client(`/api/subscriptions/${ids.a!.subscriptionId}`, { method: "PATCH", body: { isFasum: true } })).status).toBe(403);
      expect((await client(`/api/subscriptions/${ids.a!.subscriptionId}/move-port`, { method: "POST", body: { odpPortId: portIds[8] } })).status).toBe(403);
    }
    for (const client of [owner, superAdmin]) {
      expect((await client(`/api/customers/${ids.a!.customerId}`, { method: "PATCH", body: { notes: "oleh owner" } })).status).toBe(200);
    }
    expect((await db.select().from(customers).where(eq(customers.id, ids.a!.customerId)))[0]!.name).toBe(NAMES.a);
  });

  it("daftar & profil: semua role bisa membaca (sales ikut), tanpa role ditolak", async () => {
    for (const [name, client] of Object.entries(ALL_ROLES())) {
      const list = await client(`/api/customers?q=${encodeURIComponent("Keputusan")}`);
      expect(list.status, name).toBe(200);
      expect((await j(list)).items.length).toBeGreaterThanOrEqual(2);
      expect((await client(`/api/customers/${ids.a!.customerId}`)).status, name).toBe(200);
    }
    expect((await norole("/api/customers")).status).toBe(403);
    expect((await norole(`/api/customers/${ids.a!.customerId}`)).status).toBe(403);
  });

  it("sales melihat identitas & kontak, tetapi tidak tagihan, riwayat isolir, lampiran, audit, maupun NIK", async () => {
    const full = await j(admin(`/api/customers/${ids.a!.customerId}`));
    expect(full.restricted).toBe(false);
    expect(full.audit.length).toBeGreaterThan(0);

    const p = await j(sales(`/api/customers/${ids.a!.customerId}`));
    expect(p.restricted).toBe(true);
    expect(p.customer).toMatchObject({ name: NAMES.a, code: "153131", phone: "6281200000101", nik: null });
    expect(p.subscriptions[0]).toMatchObject({ pppoeUsername: "153131", hasPppoePassword: true });
    expect(p).toMatchObject({ payments: [], isolationEvents: [], attachments: [], audit: [] });
    expect(p.paymentSummary).toEqual({ count: 0, totalAmount: 0, lastPaidAt: null });
    expect(JSON.stringify(p)).not.toContain(NIK);

    for (const client of [owner, admin, kasir, noc, teknisi]) {
      expect((await j(client(`/api/customers/${ids.a!.customerId}`))).restricted).toBe(false);
    }
  });

  it("NIK: owner, super_admin, admin, kasir melihatnya (juga di audit); noc, teknisi, sales tidak", async () => {
    for (const [name, client] of Object.entries(ALL_ROLES())) {
      const res = await client(`/api/customers/${ids.a!.customerId}`);
      const text = await res.text();
      const sees = ["owner", "superAdmin", "admin", "kasir"].includes(name);
      expect(text.includes(NIK), name).toBe(sees);
      expect(JSON.parse(text).customer.nik, name).toBe(sees ? NIK : null);
      if (name !== "sales") {
        const created = JSON.parse(text).audit.find((x: { action: string }) => x.action === "customer.create");
        expect(created.after.nik, name).toBe(sees ? NIK : null);
      }
    }
  });

  it("link foto KTP hanya untuk admin, kasir, owner, super_admin", async () => {
    const [ktp] = await db.insert(attachments).values({ ownerType: "customer", ownerId: ids.a!.customerId, kind: "ktp", externalUrl: KTP_URL }).returning();
    try {
      for (const [name, client] of Object.entries(ALL_ROLES())) {
        const text = await (await client(`/api/customers/${ids.a!.customerId}`)).text();
        const sees = ["owner", "superAdmin", "admin", "kasir"].includes(name);
        expect(text.includes(KTP_URL), name).toBe(sees);
        if (name === "noc" || name === "teknisi") {
          expect(JSON.parse(text).attachments.find((x: { id: string }) => x.id === ktp!.id)).toMatchObject({ kind: "ktp", externalUrl: null });
        }
      }
    } finally {
      await db.delete(attachments).where(eq(attachments.id, ktp!.id));
    }
  });

  it("peta: sales melihat identitas pelanggan, pegawai tanpa role tidak", async () => {
    const find = async (client: Client) => {
      const fc = await j(client("/api/map/features?layers=customers"));
      return fc.features.find((f: { properties: { id: string } }) => f.properties.id === ids.a!.customerId).properties;
    };
    expect(await find(sales)).toMatchObject({ code: "153131", name: NAMES.a, status: "pending_install" });
    expect(await find(norole)).toMatchObject({ code: null, name: null, packageName: null, nextDueDate: null, odpCode });
  });
});

// ---------------------------------------------------------------------------
describe("password PPPoE buatan sistem", () => {
  it("dibuat otomatis (acak, unik) saat layanan dibuat tanpa password; tidak ada di payload", async () => {
    const [a, b] = [await subRow("a"), await subRow("b")];
    for (const row of [a, b]) {
      expect(row.pppoePasswordEnc).toMatch(/^v1:/);
      expect(looksGeneratedPppoePassword(box.decrypt(row.pppoePasswordEnc!))).toBe(true);
      expect(row.pppoePasswordRotatedAt).not.toBeNull();
      // belum dipasang: pending_install akan menerima password saat provisioning pertama
      expect(row.pppoeSyncPending).toBe(false);
    }
    expect(box.decrypt(a.pppoePasswordEnc!)).not.toBe(box.decrypt(b.pppoePasswordEnc!));

    const profile = await j(admin(`/api/customers/${ids.a!.customerId}`));
    expect(profile.subscriptions[0]).toMatchObject({ hasPppoePassword: true, pppoeSyncPending: false });
    expect(profile.subscriptions[0].pppoePasswordRotatedAt).toBeTruthy();
    expect(Object.keys(profile.subscriptions[0])).not.toContain("pppoePassword");
    expect(Object.keys(profile.subscriptions[0])).not.toContain("pppoePasswordEnc");
  });

  it("password yang diisi manual saat membuat layanan tetap dihormati (tidak ditimpa generator)", async () => {
    const res = await create(admin, NAMES.c, 3, "c", {}, { pppoePassword: MANUAL_PASSWORD });
    expect(res.status).toBe(201);
    expect(box.decrypt((await subRow("c")).pppoePasswordEnc!)).toBe(MANUAL_PASSWORD);
  });

  it("layanan aktif langsung dari pembuatan ditandai perlu sinkron ke router/ONU", async () => {
    const res = await create(admin, NAMES.d, 4, "d", {}, { status: "active", isFasum: true, psbDate: today });
    expect(res.status).toBe(201);
    expect((await subRow("d")).pppoeSyncPending).toBe(true);
  });

  it("buat ulang: admin ke atas; password berubah, ditandai perlu sinkron, nilainya tidak dikembalikan", async () => {
    const url = `/api/subscriptions/${ids.a!.subscriptionId}/pppoe-password/regenerate`;
    for (const client of [kasir, noc, teknisi, sales, norole]) expect((await client(url, { method: "POST" })).status).toBe(403);

    expect((await activate("a")).status).toBe(200);
    const before = await subRow("a");
    const oldPassword = box.decrypt(before.pppoePasswordEnc!);
    const res = await admin(url, { method: "POST" });
    expect(res.status).toBe(200);
    const body = await j(res);
    expect(body).toMatchObject({ id: ids.a!.subscriptionId, pppoeUsername: "153131", hasPppoePassword: true, pppoeSyncPending: true });
    expect(Object.keys(body).sort()).toEqual(["hasPppoePassword", "id", "pppoePasswordRotatedAt", "pppoeSyncPending", "pppoeUsername"]);

    const after = await subRow("a");
    const newPassword = box.decrypt(after.pppoePasswordEnc!);
    expect(newPassword).not.toBe(oldPassword);
    expect(looksGeneratedPppoePassword(newPassword)).toBe(true);
    expect(after.pppoeSyncPending).toBe(true);
    expect(JSON.stringify(body)).not.toContain(newPassword);

    // owner & super_admin juga boleh; layanan tidak ada = 404; bukan uuid = 400
    expect((await owner(url, { method: "POST" })).status).toBe(200);
    expect((await superAdmin(url, { method: "POST" })).status).toBe(200);
    expect((await admin("/api/subscriptions/00000000-0000-4000-8000-000000000000/pppoe-password/regenerate", { method: "POST" })).status).toBe(404);
    expect((await admin("/api/subscriptions/bukan-uuid/pppoe-password/regenerate", { method: "POST" })).status).toBe(400);

    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, ids.a!.subscriptionId));
    const entry = audits.find((x) => x.action === "subscription.pppoe_password_regenerate")!;
    expect(entry.after).toMatchObject({ hasPppoePassword: true, pppoeSyncPending: true });
    expect(JSON.stringify(audits)).not.toContain(newPassword);
    expect(JSON.stringify(audits)).not.toContain(oldPassword);
  });

  it("reveal: hanya owner/super_admin/noc, tidak di-cache, tercatat di audit", async () => {
    const url = `/api/subscriptions/${ids.a!.subscriptionId}/pppoe-password/reveal`;
    for (const client of [admin, kasir, teknisi, sales, norole]) expect((await client(url, { method: "POST" })).status).toBe(403);
    expect((await app.request(url, { method: "POST", headers: { origin: ORIGIN } })).status).toBe(401);

    const expected = box.decrypt((await subRow("a")).pppoePasswordEnc!);
    const res = await noc(url, { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store, private");
    expect(await j(res)).toEqual({ password: expected });
    expect(await j(owner(url, { method: "POST" }))).toEqual({ password: expected });
    expect(await j(superAdmin(url, { method: "POST" }))).toEqual({ password: expected });
    // GET tidak tersedia (tidak bisa dibuka lewat link / prefetch)
    expect([404, 405]).toContain((await noc(url)).status);

    const audits = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, ids.a!.subscriptionId))).filter((x) => x.action === "reveal_pppoe_password");
    expect(audits).toHaveLength(3);
    expect(audits.map((x) => x.actorLabel).sort()).toEqual(["Uji Keputusan noc", "Uji Keputusan owner", "Uji Keputusan super_admin"]);
    expect(audits.every((x) => x.entityType === "subscription")).toBe(true);
    expect(JSON.stringify(audits)).not.toContain(expected);
  });

  it("riwayat audit di profil memuat catatan reveal tanpa nilainya", async () => {
    const p = await j(admin(`/api/customers/${ids.a!.customerId}`));
    expect(p.audit.some((x: { action: string }) => x.action === "reveal_pppoe_password")).toBe(true);
  });

  it("reveal ditolak untuk layanan tanpa password (migrasi, belum dirotasi); rotasi eksplisit membuatnya", async () => {
    // Layanan hasil migrasi: tanpa password buatan sistem
    await db.update(subscriptions).set({ pppoePasswordEnc: null, pppoePasswordRotatedAt: null, pppoeSyncPending: false }).where(eq(subscriptions.id, ids.b!.subscriptionId));
    const p = await j(admin(`/api/customers/${ids.b!.customerId}`));
    expect(p.subscriptions[0]).toMatchObject({ hasPppoePassword: false, pppoePasswordRotatedAt: null, pppoeSyncPending: false });
    const url = `/api/subscriptions/${ids.b!.subscriptionId}/pppoe-password/reveal`;
    const res = await noc(url, { method: "POST" });
    expect(res.status).toBe(404);
    expect((await j(res)).error).toContain("password lama belum dirotasi");
    // tidak ada catatan audit untuk percobaan yang tidak menghasilkan password
    const reveals = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, ids.b!.subscriptionId))).filter((x) => x.action === "reveal_pppoe_password");
    expect(reveals).toHaveLength(0);

    // rotasi eksplisit menghasilkan password buatan sistem
    expect((await admin(`/api/subscriptions/${ids.b!.subscriptionId}/pppoe-password/regenerate`, { method: "POST" })).status).toBe(200);
    expect(looksGeneratedPppoePassword((await j(noc(url, { method: "POST" }))).password)).toBe(true);
  });

  it("layanan berhenti: buat ulang & reveal ditolak", async () => {
    expect((await admin(`/api/subscriptions/${ids.c!.subscriptionId}`, { method: "PATCH", body: { status: "terminated", reason: "Pindah rumah (uji)" } })).status).toBe(200);
    expect((await admin(`/api/subscriptions/${ids.c!.subscriptionId}/pppoe-password/regenerate`, { method: "POST" })).status).toBe(409);
    expect((await noc(`/api/subscriptions/${ids.c!.subscriptionId}/pppoe-password/reveal`, { method: "POST" })).status).toBe(409);
  });

  it("password manual (menimpa): hanya owner/super_admin, tidak untuk admin", async () => {
    const url = `/api/subscriptions/${ids.a!.subscriptionId}/pppoe-password`;
    expect((await admin(url, { method: "PUT", body: { password: MANUAL_PASSWORD } })).status).toBe(403);
    const ok = await owner(url, { method: "PUT", body: { password: MANUAL_PASSWORD } });
    expect(ok.status).toBe(200);
    expect(await j(ok)).toMatchObject({ hasPppoePassword: true, pppoeSyncPending: true });
    expect(box.decrypt((await subRow("a")).pppoePasswordEnc!)).toBe(MANUAL_PASSWORD);
  });

  it("password tidak pernah muncul di respons mana pun selain reveal", async () => {
    const secrets = [MANUAL_PASSWORD];
    for (const row of await db.select().from(subscriptions).where(inArray(subscriptions.id, Object.values(ids).map((i) => i.subscriptionId)))) {
      if (row.pppoePasswordEnc) secrets.push(box.decrypt(row.pppoePasswordEnc));
    }
    expect(responses.length).toBeGreaterThan(30);
    for (const r of responses) {
      for (const secret of secrets) expect(r).not.toContain(secret);
      expect(r).not.toContain("pppoePasswordEnc");
      expect(r).not.toMatch(/v1:[\w-]+:[\w-]+:/);
    }
  });
});

// ---------------------------------------------------------------------------
describe("tunda isolir per layanan", () => {
  const url = () => `/api/subscriptions/${ids.a!.subscriptionId}/isolation-deferral`;
  const until = addDays(today, 7);

  it("hanya admin & kasir (owner/super_admin selalu) yang boleh; noc, teknisi, sales, tanpa role ditolak", async () => {
    for (const client of [noc, teknisi, sales, norole]) {
      expect((await client(url(), { method: "PUT", body: { until, reason: "Gajian tanggal tua" } })).status).toBe(403);
      expect((await client(url(), { method: "DELETE" })).status).toBe(403);
    }
    expect((await subRow("a")).isolationDeferredUntil).toBeNull();
  });

  it("validasi: tanggal & alasan wajib, tidak boleh lampau atau lebih dari 60 hari", async () => {
    const put = (body: unknown) => kasir(url(), { method: "PUT", body });
    expect((await put({ until: "bukan-tanggal", reason: "Alasan uji" })).status).toBe(400);
    expect((await put({ until })).status).toBe(400);
    expect((await put({ until, reason: "  " })).status).toBe(400);
    const past = await put({ until: addDays(today, -1), reason: "Alasan uji" });
    expect(past.status).toBe(400);
    expect((await j(past)).error).toContain("sebelum hari ini");
    const far = await put({ until: addDays(today, 61), reason: "Alasan uji" });
    expect(far.status).toBe(400);
    expect((await j(far)).error).toContain("maksimal 60 hari");
    expect((await put({ until: addDays(today, 60), reason: "Alasan uji" })).status).toBe(200);
    expect((await kasir(url(), { method: "DELETE" })).status).toBe(200);
  });

  it("kasir menunda: tersimpan dengan alasan & pelaku, tampil di profil dan daftar, tercatat di audit", async () => {
    const res = await kasir(url(), { method: "PUT", body: { until, reason: "Gajian tanggal tua" } });
    expect(res.status).toBe(200);
    expect(await j(res)).toMatchObject({ isolationDeferredUntil: until, isolationDeferReason: "Gajian tanggal tua" });
    const row = await subRow("a");
    expect(row.isolationDeferredBy).not.toBeNull();
    expect(row.isolationDeferredAt).not.toBeNull();

    const p = await j(admin(`/api/customers/${ids.a!.customerId}`));
    expect(p.subscriptions[0]).toMatchObject({
      isolationDeferredUntil: until,
      isolationDeferReason: "Gajian tanggal tua",
      isolationDeferredByName: "Uji Keputusan kasir",
      isolationDeferred: true,
    });
    expect(p.audit.find((x: { action: string }) => x.action === "subscription.isolation_defer").after).toEqual({
      isolationDeferredUntil: until,
      isolationDeferReason: "Gajian tanggal tua",
    });

    const list = await j(sales("/api/customers?q=Keputusan%20Satu"));
    expect(list.items[0].main).toMatchObject({ isolationDeferredUntil: until, isolationDeferred: true });
  });

  it("admin mengganti tanggal tunda; membatalkan mengosongkan semua kolom; batal tanpa tunda = 409", async () => {
    const longer = addDays(today, 14);
    expect(await j(admin(url(), { method: "PUT", body: { until: longer, reason: "Diperpanjang" } }))).toMatchObject({ isolationDeferredUntil: longer, isolationDeferReason: "Diperpanjang" });
    const del = await admin(url(), { method: "DELETE" });
    expect(del.status).toBe(200);
    expect(await j(del)).toMatchObject({ isolationDeferredUntil: null, isolationDeferReason: null, isolationDeferredBy: null, isolationDeferredAt: null });
    const again = await admin(url(), { method: "DELETE" });
    expect(again.status).toBe(409);
    const p = await j(admin(`/api/customers/${ids.a!.customerId}`));
    expect(p.audit.some((x: { action: string }) => x.action === "subscription.isolation_defer_clear")).toBe(true);
    expect(p.subscriptions[0].isolationDeferred).toBe(false);
  });

  it("hanya untuk layanan aktif non-fasum", async () => {
    const body = { until, reason: "Gajian tanggal tua" };
    // menunggu pasang
    expect((await admin(`/api/subscriptions/${ids.b!.subscriptionId}/isolation-deferral`, { method: "PUT", body })).status).toBe(409);
    // fasum (aktif)
    const fasum = await admin(`/api/subscriptions/${ids.d!.subscriptionId}/isolation-deferral`, { method: "PUT", body });
    expect(fasum.status).toBe(409);
    expect((await j(fasum)).error).toContain("fasum");
    expect((await admin("/api/subscriptions/00000000-0000-4000-8000-000000000000/isolation-deferral", { method: "PUT", body })).status).toBe(404);
  });

  it("tunda hilang otomatis saat layanan diisolir/berhenti atau menjadi fasum", async () => {
    expect((await admin(url(), { method: "PUT", body: { until, reason: "Uji isolir manual" } })).status).toBe(200);
    expect((await admin(`/api/subscriptions/${ids.a!.subscriptionId}`, { method: "PATCH", body: { status: "isolated", reason: "Isolir manual (uji)" } })).status).toBe(200);
    expect(await subRow("a")).toMatchObject({ status: "isolated", isolationDeferredUntil: null, isolationDeferReason: null, isolationDeferredBy: null });
    // layanan yang sudah diisolir tidak bisa ditunda lagi
    expect((await admin(url(), { method: "PUT", body: { until, reason: "Terlambat" } })).status).toBe(409);
    expect((await admin(`/api/subscriptions/${ids.a!.subscriptionId}`, { method: "PATCH", body: { status: "active" } })).status).toBe(200);

    expect((await admin(url(), { method: "PUT", body: { until, reason: "Uji fasum" } })).status).toBe(200);
    expect((await admin(`/api/subscriptions/${ids.a!.subscriptionId}`, { method: "PATCH", body: { isFasum: true } })).status).toBe(200);
    expect((await subRow("a")).isolationDeferredUntil).toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("pengaturan: mode isolir, nomor admin, SSID hotspot", () => {
  const put = (client: Client, key: string, body: unknown) => client(`/api/settings/${key}`, { method: "PUT", body });
  const current = async (key: string) => (await j(owner("/api/settings")))[key];

  it("bawaan: isolir manual, toleransi 0 hari, SSID OMVI-{{nomor_admin}}, nomor admin kosong", async () => {
    const s = await j(admin("/api/settings"));
    expect(s.isolation).toMatchObject({ mode: "manual", graceDays: 0, isolateProfile: "ISOLIR" });
    expect(s.isolation).not.toHaveProperty("autoIsolate");
    expect(s.provisioning).toMatchObject({ ssidTemplate: "OMVI-{{nomor_admin}}" });
    expect(s.provisioning).not.toHaveProperty("ssidPrefix");
    expect(s.company.adminWhatsapp).toBe("");
  });

  it("mode isolir: hanya owner/super_admin yang boleh mengubah; nilai di luar manual/auto ditolak", async () => {
    const base = { ...(await current("isolation")) };
    for (const client of [admin, kasir, noc, sales]) expect((await put(client, "isolation", { ...base, mode: "auto" })).status).toBe(403);
    expect((await put(owner, "isolation", { ...base, mode: "otomatis" })).status).toBe(400);
    expect((await put(owner, "isolation", { ...base, graceDays: 31 })).status).toBe(400);
    expect((await put(owner, "isolation", { ...base, graceDays: -1 })).status).toBe(400);

    const auto = await put(owner, "isolation", { ...base, mode: "auto", graceDays: 2 });
    expect(auto.status).toBe(200);
    expect(await j(auto)).toMatchObject({ mode: "auto", graceDays: 2 });
    expect((await current("isolation")).mode).toBe("auto");
    const back = await put(superAdmin, "isolation", { ...base, mode: "manual", graceDays: 0 });
    expect(await j(back)).toMatchObject({ mode: "manual" });
  });

  it("flag lama autoIsolate dibuang; mode yang tidak dikirim jatuh ke manual", async () => {
    const base = { ...(await current("isolation")) };
    delete base.mode;
    const res = await put(owner, "isolation", { ...base, autoIsolate: true });
    expect(res.status).toBe(200);
    const saved = await j(res);
    expect(saved.mode).toBe("manual");
    expect(saved).not.toHaveProperty("autoIsolate");
  });

  it("nomor WhatsApp admin dinormalisasi; kosong boleh; format salah ditolak", async () => {
    const base = { ...(await current("company")) };
    const ok = await put(owner, "company", { ...base, adminWhatsapp: "0812-0000-0001" });
    expect(ok.status).toBe(200);
    expect((await j(ok)).adminWhatsapp).toBe("6281200000001");
    expect((await current("company")).adminWhatsapp).toBe("6281200000001");
    expect((await put(owner, "company", { ...base, adminWhatsapp: "abc" })).status).toBe(400);
    expect((await put(owner, "company", { ...base, adminWhatsapp: "+62 812-0000-0002" })).status).toBe(200);
    expect((await put(owner, "company", { ...base, adminWhatsapp: "" })).status).toBe(200);
    expect((await current("company")).adminWhatsapp).toBe("");
    // pengaturan lama tanpa kolom ini tetap bisa disimpan (bawaan kosong)
    const { adminWhatsapp: _drop, ...legacy } = base;
    expect((await put(owner, "company", legacy)).status).toBe(200);
  });

  it("template SSID divalidasi: variabel dikenal, tanpa spasi/karakter berbahaya", async () => {
    const base = { ...(await current("provisioning")) };
    const ok = await put(owner, "provisioning", { ...base, ssidTemplate: "OMVI-{{id_pelanggan}}" });
    expect(ok.status).toBe(200);
    expect((await j(ok)).ssidTemplate).toBe("OMVI-{{id_pelanggan}}");
    for (const bad of ["", "OMVI {{nomor_admin}}", "OMVI-{{rahasia}}", "OMVI;reload", "OMVI-{{nomor_admin", "x".repeat(65)]) {
      expect((await put(owner, "provisioning", { ...base, ssidTemplate: bad })).status, bad).toBe(400);
    }
    expect((await put(admin, "provisioning", { ...base, ssidTemplate: "OMVI-X" })).status).toBe(403);
    // template kembali ke bawaan
    expect((await put(owner, "provisioning", { ...base, ssidTemplate: "OMVI-{{nomor_admin}}" })).status).toBe(200);
  });
});
