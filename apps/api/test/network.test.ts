/**
 * Uji integrasi MikroTik di API: router (CRUD, tes koneksi, mode live), pengaturan dry-run, aksi
 * jaringan per layanan, kontrak enqueueNetworkAction, dan rekonsiliasi. Router = simulator RouterOS
 * di 127.0.0.1 (tidak pernah menghubungi router sungguhan); antrean = transport memori (tanpa Valkey).
 * Data fiktif: email *@test.local, "Pelanggan Contoh", IP 192.0.2.x.
 */
import { eq, inArray } from "@omvi/db";
import { auditLogs, customers, isolationEvents, networkDevices, packages, settings, staff, staffRoles, subscriptions } from "@omvi/db/schema";
import { createTestCertificate, RouterOsSimulator } from "@omvi/mikrotik/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { setPppoeMode } from "./pppoe-mode-helpers";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { createMemoryNetworkTransport, enqueueNetworkAction, setNetworkJobTransport, type MemoryNetworkTransport } from "../src/services/network-actions";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const responses: string[] = [];
const userIds = new Map<StaffRole, string>();

async function login(role: StaffRole): Promise<Client> {
  const email = `jaringan-${role}@test.local`;
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji Jaringan ${role}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  await db.insert(staffRoles).values({ staffId: row!.id, role });
  userIds.set(role, user.id);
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

let owner: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client;
let sim: RouterOsSimulator;
let transport: MemoryNetworkTransport;
const createdRouters: string[] = [];
const createdSubs: string[] = [];
const createdCustomers: string[] = [];
const createdPackages: string[] = [];
const ROUTER_PASSWORD = "rahasia-router-uji";
let n = 0;

async function setMikrotik(value: { dryRun: boolean; defaultRouterId: string | null }) {
  await db.insert(settings).values({ key: "mikrotik", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

async function makeRouter(over: Record<string, unknown> = {}) {
  const opts = sim.clientOptions();
  const res = await admin("/api/network/routers", {
    method: "POST",
    body: { name: `RB-UJI-${++n}-${Date.now() % 100000}`, host: "127.0.0.1", apiPort: sim.port, apiTls: false, username: opts.username, password: opts.password, ...over },
  });
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
  const router = (await res.json()) as any;
  createdRouters.push(router.id);
  return router as { id: string; name: string; tlsFingerprint: string | null };
}

async function makeSub(status: "pending_install" | "active" | "isolated" | "suspended" | "terminated", opts: { profile?: string; withPassword?: boolean } = {}) {
  const tag = `${Date.now() % 1_000_000}${++n}`;
  const [pkg] = await db
    .insert(packages)
    .values({ name: `Paket Jaringan ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: opts.profile ?? "PAKET-10M" })
    .returning();
  createdPackages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `NET${tag}`, name: "Pelanggan Contoh" }).returning();
  createdCustomers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status,
      pppoeUsername: `net-${tag}`,
      pppoePasswordEnc: opts.withPassword === false ? null : "v1:x:y:z",
      nextDueDate: "2026-12-31",
      activatedAt: status === "pending_install" ? null : new Date(),
    })
    .returning();
  createdSubs.push(sub!.id);
  return { sub: sub!, customer: customer!, pkg: pkg! };
}

beforeAll(async () => {
  await setPppoeMode("unique"); // perilaku password unik per layanan (mode bersama diuji di pppoe-shared.test.ts)
  [owner, admin, noc, kasir, teknisi] = await Promise.all([login("owner"), login("admin"), login("noc"), login("kasir"), login("teknisi")]);
  sim = await RouterOsSimulator.start();
  sim.addProfile({ name: "PAKET-10M" }); // ISOLIR sudah ada bawaan simulator
  transport = createMemoryNetworkTransport();
  setNetworkJobTransport(transport);
});

afterAll(async () => {
  const simPassword = sim.clientOptions().password;
  await sim.close();
  setNetworkJobTransport(null);
  await setMikrotik({ dryRun: true, defaultRouterId: null });
  if (createdSubs.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, createdSubs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, createdSubs));
  }
  if (createdCustomers.length) await db.delete(customers).where(inArray(customers.id, createdCustomers));
  if (createdPackages.length) await db.delete(packages).where(inArray(packages.id, createdPackages));
  if (createdRouters.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, createdRouters));
    await db.delete(networkDevices).where(inArray(networkDevices.id, createdRouters));
  }
  // Rahasia tidak boleh bocor di respons mana pun
  for (const r of responses) {
    expect(r).not.toContain(ROUTER_PASSWORD);
    expect(r).not.toContain(simPassword);
    expect(r).not.toMatch(/passwordEnc|pppoePasswordEnc/);
  }
  await pool.end();
});

beforeEach(async () => {
  transport.jobs.length = 0;
  transport.failWith = null;
  sim.clearFaults();
});

describe("router: RBAC & validasi", () => {
  it("tanpa login 401; kasir/teknisi 403; admin dan NOC boleh", async () => {
    expect((await app.request("/api/network/routers")).status).toBe(401);
    for (const client of [kasir, teknisi]) {
      expect((await client("/api/network/routers")).status).toBe(403);
      expect((await client("/api/network/routers", { method: "POST", body: { name: "X", host: "127.0.0.1" } })).status).toBe(403);
      expect((await client("/api/network/status")).status).toBe(403);
    }
    expect((await admin("/api/network/routers")).status).toBe(200);
    expect((await noc("/api/network/routers")).status).toBe(200);
  });

  it("input tidak valid ditolak dengan pesan Indonesia", async () => {
    const bad = async (body: Record<string, unknown>) => {
      const res = await admin("/api/network/routers", { method: "POST", body: { name: "RB-X", host: "127.0.0.1", ...body } });
      expect(res.status, JSON.stringify(body)).toBe(400);
      return JSON.stringify(await res.json());
    };
    expect(await bad({ host: "http://192.0.2.1" })).toContain("Host harus nama host atau alamat IP");
    expect(await bad({ host: "192.0.2.1:8729" })).toContain("Host harus");
    expect(await bad({ name: "" })).toBeTruthy();
    expect(await bad({ apiPort: 0 })).toBeTruthy();
    expect(await bad({ apiPort: 70_000 })).toBeTruthy();
    expect(await bad({ role: "firewall" })).toBeTruthy();
    expect(await bad({ tlsFingerprint: "bukan-sidik-jari" })).toBeTruthy();
    expect(await bad({ apiTls: false, tlsFingerprint: "A".repeat(64) })).toContain("Sidik jari sertifikat hanya untuk koneksi TLS");
    expect(await bad({ apiTls: false, liveMode: true })).toContain("Mode live mewajibkan koneksi TLS");
  });
});

describe("router: CRUD tanpa membocorkan password", () => {
  it("buat, daftar, ubah, hapus; password terenkripsi dan tidak pernah dikembalikan", async () => {
    const created = await makeRouter({ password: ROUTER_PASSWORD, notes: "Router uji" });
    expect(created).toMatchObject({ kind: "mikrotik", role: "pppoe_server", active: true, liveMode: false, hasPassword: true, apiTls: false });
    expect(JSON.stringify(created)).not.toContain(ROUTER_PASSWORD);
    expect(created).not.toHaveProperty("passwordEnc");
    expect(created).not.toHaveProperty("password");

    const [row] = await db.select().from(networkDevices).where(eq(networkDevices.id, created.id));
    expect(row!.passwordEnc).toMatch(/^v1:/);
    expect(row!.passwordEnc).not.toContain(ROUTER_PASSWORD);

    const list = await j(admin("/api/network/routers"));
    const listed = list.find((r: { id: string }) => r.id === created.id);
    expect(listed).toMatchObject({ hasPassword: true, hasSnmpCommunity: false });
    expect(JSON.stringify(list)).not.toMatch(/passwordEnc|rahasia-router/);

    // Ubah nama + hapus password lewat null
    const patched = await j(admin(`/api/network/routers/${created.id}`, { method: "PATCH", body: { name: `${created.name}-b`, password: null, active: false } }));
    expect(patched).toMatchObject({ name: `${created.name}-b`, hasPassword: false, active: false });
    const again = await j(admin(`/api/network/routers/${created.id}`, { method: "PATCH", body: { password: "sandi-baru-uji" } }));
    expect(again.hasPassword).toBe(true);

    // Audit mencatat tanpa password (kolom Enc disamarkan)
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, created.id));
    expect(logs.map((l) => l.action).sort()).toEqual(["router.create", "router.update", "router.update"]);
    expect(JSON.stringify(logs)).not.toContain(ROUTER_PASSWORD);
    expect(JSON.stringify(logs)).not.toContain("sandi-baru-uji");
    expect(JSON.stringify(logs)).not.toContain("v1:");

    expect((await admin(`/api/network/routers/${created.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await admin(`/api/network/routers/${created.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await admin(`/api/network/routers/${created.id}`, { method: "PATCH", body: { name: "Z" } })).status).toBe(404);
  });

  it("admin/NOC tidak bisa mengalihkan kredensial tersimpan: ubah host/port/TLS/username wajib disertai password", async () => {
    const r = await makeRouter({ password: ROUTER_PASSWORD });
    const patch = (client: Client, body: Record<string, unknown>) => client(`/api/network/routers/${r.id}`, { method: "PATCH", body });
    for (const client of [admin, noc]) {
      for (const body of [{ host: "192.0.2.77" }, { apiPort: 9999 }, { apiTls: true }, { username: "pengguna-lain" }]) {
        const res = await patch(client, body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(JSON.stringify(await res.json())).toContain("wajib disertai password");
      }
    }
    const [unchanged] = await db.select().from(networkDevices).where(eq(networkDevices.id, r.id));
    expect(unchanged).toMatchObject({ host: "127.0.0.1", apiTls: false });
    // Nilai yang sama (tidak berubah) dan perubahan non-koneksi tidak memerlukan password
    expect((await patch(admin, { host: "127.0.0.1", name: `${r.name}-c` })).status).toBe(200);
    // Dengan password baru: boleh
    expect(await j(patch(noc, { host: "192.0.2.77", password: "sandi-baru-uji" }))).toMatchObject({ host: "192.0.2.77", hasPassword: true });
    // Mengosongkan password juga boleh (tidak ada kredensial yang bisa bocor)
    expect(await j(patch(admin, { host: "127.0.0.1", password: null }))).toMatchObject({ host: "127.0.0.1", hasPassword: false });
    // Owner boleh tanpa mengisi ulang
    await patch(admin, { password: ROUTER_PASSWORD });
    expect(await j(patch(owner, { host: "192.0.2.78" }))).toMatchObject({ host: "192.0.2.78", hasPassword: true });
  });

  it("nama router kembar -> 409 dengan pesan ramah", async () => {
    const r = await makeRouter();
    const dup = await admin("/api/network/routers", { method: "POST", body: { name: r.name, host: "127.0.0.1" } });
    expect(dup.status).toBe(409);
    expect(JSON.stringify(responses.at(-1))).toContain("Nama router sudah dipakai");
  });

  it("router bawaan tidak bisa dihapus selama masih dipilih di pengaturan", async () => {
    const r = await makeRouter();
    expect((await owner("/api/settings/mikrotik", { method: "PUT", body: { dryRun: true, defaultRouterId: r.id } })).status).toBe(200);
    expect((await admin(`/api/network/routers/${r.id}`, { method: "DELETE" })).status).toBe(409);
    await owner("/api/settings/mikrotik", { method: "PUT", body: { dryRun: true, defaultRouterId: null } });
    expect((await admin(`/api/network/routers/${r.id}`, { method: "DELETE" })).status).toBe(204);
  });
});

describe("router: mode live per router", () => {
  it("hanya owner/super admin yang boleh menyalakan live (wajib TLS); mematikan boleh admin; semua diaudit", async () => {
    const cert = createTestCertificate();
    const tls = await RouterOsSimulator.start({ tls: { key: cert.key, cert: cert.cert } });
    try {
      const r = await makeRouter({ apiPort: tls.port, apiTls: true, tlsFingerprint: tls.fingerprint256 });
      expect((await admin(`/api/network/routers/${r.id}`, { method: "PATCH", body: { liveMode: true } })).status).toBe(403);
      expect((await noc(`/api/network/routers/${r.id}`, { method: "PATCH", body: { liveMode: true } })).status).toBe(403);
      // TLS dimatikan sambil live -> ditolak
      expect((await owner(`/api/network/routers/${r.id}`, { method: "PATCH", body: { liveMode: true, apiTls: false, tlsFingerprint: null } })).status).toBe(400);
      expect(await j(owner(`/api/network/routers/${r.id}`, { method: "PATCH", body: { liveMode: true } }))).toMatchObject({ liveMode: true });
      // Router live tidak boleh kehilangan TLS
      expect((await admin(`/api/network/routers/${r.id}`, { method: "PATCH", body: { apiTls: false, tlsFingerprint: null } })).status).toBe(400);
      expect(await j(admin(`/api/network/routers/${r.id}`, { method: "PATCH", body: { liveMode: false } }))).toMatchObject({ liveMode: false });
      const actions = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, r.id))).map((l) => l.action);
      expect(actions).toContain("router.live_enabled");
      expect(actions).toContain("router.live_disabled");
    } finally {
      await tls.close();
    }
  });

  it("membuat router langsung live oleh admin ditolak", async () => {
    const res = await admin("/api/network/routers", { method: "POST", body: { name: "RB-LIVE", host: "127.0.0.1", apiTls: true, liveMode: true } });
    expect(res.status).toBe(403);
  });
});

describe("tes koneksi router", () => {
  it("terhubung ke simulator: versi, uptime, CPU dilaporkan; password tidak ikut", async () => {
    sim.setResource({ version: "7.16 (stable)", uptime: "1d2h3m4s", "cpu-load": "7", "board-name": "RB-UJI", "free-memory": "1000", "total-memory": "2000" });
    sim.setIdentity("MikroTik-Uji");
    const r = await makeRouter({ password: sim.clientOptions().password });
    const res = await j(admin(`/api/network/routers/${r.id}/test`, { method: "POST" }));
    expect(res).toMatchObject({ ok: true, identity: "MikroTik-Uji", version: "7.16 (stable)", uptime: "1d2h3m4s", uptimeSeconds: 93784, cpuLoad: 7, boardName: "RB-UJI" });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    expect(sim.commands().map((w) => w[0])).toEqual(expect.arrayContaining(["/system/resource/print"]));
    // Hanya perintah baca
    expect(sim.commands().every((w) => w[0]!.endsWith("/print") || ["/login", "/quit"].includes(w[0]!))).toBe(true); // hanya baca
  });

  it("password salah / router mati / belum ada kredensial dilaporkan tanpa error 500", async () => {
    const wrong = await makeRouter({ password: "salah-uji" });
    expect(await j(admin(`/api/network/routers/${wrong.id}/test`, { method: "POST" }))).toMatchObject({ ok: false, code: "auth_failed" });

    const dead = await RouterOsSimulator.start();
    const deadPort = dead.port;
    await dead.close();
    const down = await makeRouter({ apiPort: deadPort, password: "apa-saja" });
    expect(await j(admin(`/api/network/routers/${down.id}/test`, { method: "POST" }))).toMatchObject({ ok: false, code: "connection_failed" });

    const noCreds = await makeRouter({ username: undefined });
    const res = await admin(`/api/network/routers/${noCreds.id}/test`, { method: "POST" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("belum diisi") });

    expect((await admin(`/api/network/routers/${crypto.randomUUID()}/test`, { method: "POST" })).status).toBe(404);
    expect((await kasir(`/api/network/routers/${wrong.id}/test`, { method: "POST" })).status).toBe(403);
  });

  it("TLS: sidik jari yang cocok diterima, yang salah ditolak (tls_failed)", async () => {
    const cert = createTestCertificate();
    const other = createTestCertificate();
    const tls = await RouterOsSimulator.start({ tls: { key: cert.key, cert: cert.cert } });
    try {
      const pw = tls.clientOptions().password;
      const good = await makeRouter({ apiPort: tls.port, apiTls: true, tlsFingerprint: cert.fingerprint256, password: pw });
      expect(good.tlsFingerprint).toBe(cert.fingerprint256.replaceAll(":", "").toUpperCase());
      expect(await j(admin(`/api/network/routers/${good.id}/test`, { method: "POST" }))).toMatchObject({ ok: true });
      const bad = await makeRouter({ apiPort: tls.port, apiTls: true, tlsFingerprint: other.fingerprint256, password: pw });
      expect(await j(admin(`/api/network/routers/${bad.id}/test`, { method: "POST" }))).toMatchObject({ ok: false, code: "tls_failed" });
    } finally {
      await tls.close();
    }
  });
});

describe("pengaturan mikrotik (dry-run)", () => {
  it("bawaan dry-run; hanya owner/super admin yang boleh mematikan; perubahan diaudit; admin 403", async () => {
    await setMikrotik({ dryRun: true, defaultRouterId: null });
    expect((await admin("/api/settings/mikrotik", { method: "PUT", body: { dryRun: false, defaultRouterId: null } })).status).toBe(403);
    expect((await noc("/api/settings/mikrotik", { method: "PUT", body: { dryRun: false, defaultRouterId: null } })).status).toBe(403);
    expect((await admin("/api/settings")).status).toBe(200);
    expect((await j(admin("/api/settings"))).mikrotik).toEqual({ dryRun: true, defaultRouterId: null });

    expect(await j(owner("/api/settings/mikrotik", { method: "PUT", body: { dryRun: false, defaultRouterId: null } }))).toEqual({ dryRun: false, defaultRouterId: null, writeRateLimitPerMinute: 60 });
    expect(await j(owner("/api/settings/mikrotik", { method: "PUT", body: { dryRun: true, defaultRouterId: null } }))).toEqual({ dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 60 });
    const actions = (await db.select().from(auditLogs).where(eq(auditLogs.entityId, "mikrotik"))).map((l) => l.action);
    expect(actions).toContain("mikrotik.dry_run_disabled");
    expect(actions).toContain("mikrotik.dry_run_enabled");
    expect(actions).toContain("settings.update");
  });

  it("batas tulis router per menit (#56): bawaan 60, rentang 10-600, hanya owner/super admin, diaudit", async () => {
    const put = (c: typeof owner, body: unknown) => c("/api/settings/mikrotik", { method: "PUT", body });
    expect((await put(owner, { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 120 }))).toMatchObject({ status: 200 });
    expect((await j(admin("/api/settings"))).mikrotik).toMatchObject({ writeRateLimitPerMinute: 120 });
    expect((await put(admin, { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 200 })).status).toBe(403);
    expect((await put(noc, { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 200 })).status).toBe(403);
    for (const bad of [9, 601, 0, -5, 60.5, "60", null]) {
      expect((await put(owner, { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: bad })).status, String(bad)).toBe(400);
    }
    for (const edge of [10, 600]) {
      expect((await j(put(owner, { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: edge }))).writeRateLimitPerMinute).toBe(edge);
    }
    const changes = await db.select().from(auditLogs).where(eq(auditLogs.entityId, "mikrotik"));
    expect(changes.some((l) => l.action === "settings.update" && JSON.stringify(l.after).includes("\"writeRateLimitPerMinute\":120"))).toBe(true);
    // tanpa kolom batas (klien lama) -> bawaan 60
    expect((await j(put(owner, { dryRun: true, defaultRouterId: null }))).writeRateLimitPerMinute).toBe(60);
  });

  it("validasi: router bawaan harus ada, berperan PPPoE, dan aktif", async () => {
    const put = (body: unknown) => owner("/api/settings/mikrotik", { method: "PUT", body });
    expect((await put({ dryRun: true, defaultRouterId: crypto.randomUUID() })).status).toBe(400);
    expect((await put({ dryRun: "ya" })).status).toBe(400);
    expect((await put({ dryRun: true, defaultRouterId: "bukan-uuid" })).status).toBe(400);
    const core = await makeRouter({ role: "core" });
    expect((await put({ dryRun: true, defaultRouterId: core.id })).status).toBe(400);
    const off = await makeRouter({ active: false });
    expect((await put({ dryRun: true, defaultRouterId: off.id })).status).toBe(400);
    const ok = await makeRouter();
    expect((await put({ dryRun: true, defaultRouterId: ok.id })).status).toBe(200);
    await put({ dryRun: true, defaultRouterId: null });
  });
});

describe("status & mode efektif", () => {
  it("live hanya bila dry-run global mati DAN router live; dry-run menang", async () => {
    const r = await makeRouter();
    await setMikrotik({ dryRun: true, defaultRouterId: r.id });
    expect(await j(noc("/api/network/status"))).toMatchObject({ dryRun: true, mode: "dry_run", modeReason: "pengaturan MikroTik masih dry-run", isolateProfile: "ISOLIR", router: { id: r.id, liveMode: false } });
    await setMikrotik({ dryRun: false, defaultRouterId: r.id });
    expect(await j(noc("/api/network/status"))).toMatchObject({ dryRun: false, mode: "dry_run" });
    await db.update(networkDevices).set({ liveMode: true }).where(eq(networkDevices.id, r.id));
    expect(await j(noc("/api/network/status"))).toMatchObject({ dryRun: false, mode: "live", modeReason: null });
    await setMikrotik({ dryRun: true, defaultRouterId: r.id });
    expect(await j(noc("/api/network/status"))).toMatchObject({ mode: "dry_run" });
    await setMikrotik({ dryRun: true, defaultRouterId: null });
  });
});

describe("aksi jaringan per layanan", () => {
  it("keamanan: klien tidak bisa memilih mode live/dry-run, username, atau profil lewat parameter", async () => {
    const { sub } = await makeSub("active");
    const before = transport.jobs.length;
    const res = await noc(`/api/network/subscriptions/${sub.id}/actions`, {
      method: "POST",
      body: { action: "isolate", mode: "live", dryRun: false, live: true, username: "root", profile: "default", routerId: "00000000-0000-4000-8000-000000000000", command: "/system/reset-configuration" },
    });
    expect(res.status).toBe(202);
    // Mode ditentukan server dari pengaturan (dry-run bawaan), bukan dari body
    expect(await res.json()).toMatchObject({ dryRun: true });
    const job = transport.jobs[before] as unknown as Record<string, unknown>;
    expect(Object.keys(job).sort()).not.toEqual(expect.arrayContaining(["mode", "dryRun", "username", "profile", "command"]));
    for (const k of ["mode", "dryRun", "live", "username", "profile", "command", "routerId"]) expect(job).not.toHaveProperty(k);
    // Aksi di luar daftar ditolak
    const bad = await noc(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "reset_all" } });
    expect(bad.status).toBe(400);
  });

  it("isolir sekarang: status ERP -> isolir, job masuk antrean dengan pelaku; buka isolir kembali aktif", async () => {
    const { sub } = await makeSub("active");
    const res = await noc(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "isolate" } });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ queued: true, action: "isolate", status: "isolated", statusChanged: true, dryRun: true });
    expect(transport.jobs).toHaveLength(1);
    expect(transport.jobs[0]).toMatchObject({ action: "isolate", subscriptionId: sub.id, reason: "manual", actorUserId: userIds.get("noc") });

    // Sudah isolir: aksi hanya diterapkan ulang, status tetap
    expect(await j(admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "isolate" } }))).toMatchObject({ status: "isolated", statusChanged: false });

    expect(await j(admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "restore" } }))).toMatchObject({ status: "active", statusChanged: true });
    expect(transport.jobs.map((x) => x.action)).toEqual(["isolate", "isolate", "restore"]);
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, sub.id));
    expect(logs.filter((l) => l.action === "subscription.status")).toHaveLength(2);
  });

  it("putus sesi / sinkron secret / nonaktifkan secret masuk antrean tanpa mengubah status", async () => {
    const { sub } = await makeSub("active");
    for (const action of ["kick_session", "sync_secret"]) {
      const res = await admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action } });
      expect(res.status, action).toBe(202);
    }
    expect(await j(admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "sync_secret", syncPassword: true } }))).toMatchObject({ queued: true });
    expect(transport.jobs.map((x) => [x.action, x.syncPassword ?? false])).toEqual([
      ["kick_session", false],
      ["sync_secret", false],
      ["sync_secret", true],
    ]);
    // Layanan aktif tidak boleh dinonaktifkan secretnya dari profil
    const res = await admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "disable_secret" } });
    expect(res.status).toBe(409);
    expect((await db.select().from(subscriptions).where(eq(subscriptions.id, sub.id)))[0]!.status).toBe("active");
  });

  it("status yang tidak cocok ditolak 409; layanan tidak ada 404; aksi tidak dikenal 400", async () => {
    const ended = await makeSub("terminated");
    for (const action of ["isolate", "restore", "sync_secret"]) {
      expect((await admin(`/api/network/subscriptions/${ended.sub.id}/actions`, { method: "POST", body: { action } })).status, action).toBe(409);
    }
    expect((await admin(`/api/network/subscriptions/${ended.sub.id}/actions`, { method: "POST", body: { action: "disable_secret" } })).status).toBe(202);
    expect((await admin(`/api/network/subscriptions/${crypto.randomUUID()}/actions`, { method: "POST", body: { action: "isolate" } })).status).toBe(404);
    expect((await admin(`/api/network/subscriptions/${ended.sub.id}/actions`, { method: "POST", body: { action: "reboot" } })).status).toBe(400);
    expect((await admin(`/api/network/subscriptions/bukan-uuid/actions`, { method: "POST", body: { action: "isolate" } })).status).toBe(400);
  });

  it("RBAC: kasir/teknisi/sales 403; adopsi hanya NOC/owner (admin 403)", async () => {
    const { sub } = await makeSub("active");
    for (const client of [kasir, teknisi]) {
      expect((await client(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "isolate" } })).status).toBe(403);
      expect((await client(`/api/network/subscriptions/${sub.id}/preview?action=isolate`)).status).toBe(403);
    }
    expect((await app.request(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "adopt_secret" } })).status).toBe(403);
    expect((await noc(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "adopt_secret" } })).status).toBe(202);
    expect((await owner(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "adopt_secret" } })).status).toBe(202);
    expect(transport.jobs.map((x) => x.action)).toEqual(["adopt_secret", "adopt_secret"]);
  });

  it("antrean gagal (Valkey mati): API tidak error, kegagalan tercatat di riwayat isolir", async () => {
    const { sub } = await makeSub("isolated");
    transport.failWith = "ECONNREFUSED 127.0.0.1:6379";
    const res = await admin(`/api/network/subscriptions/${sub.id}/actions`, { method: "POST", body: { action: "isolate" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ queued: false });
    const [event] = await db.select().from(isolationEvents).where(eq(isolationEvents.subscriptionId, sub.id));
    expect(event).toMatchObject({ action: "isolate", result: "failed" });
    expect(event!.detail).toContain("router tidak diubah");
  });
});

describe("pratinjau aksi", () => {
  it("data sintetis: perintah tercatat, password disamarkan, router tidak dihubungi", async () => {
    const { sub, customer } = await makeSub("active");
    const before = sim.commands().length;
    const res = await j(admin(`/api/network/subscriptions/${sub.id}/preview?action=isolate`));
    expect(res).toMatchObject({ action: "isolate", allowed: true, statusChangeTo: "isolated", profile: "ISOLIR", fromRouter: false, mode: "dry_run", outcome: { status: "ok" } });
    expect(res.commands[0]).toMatch(/^\/ppp\/secret\/set =\.id=\*DRY\d+ =profile=ISOLIR$/);
    const sync = await j(admin(`/api/network/subscriptions/${sub.id}/preview?action=sync_secret`));
    expect(sync.commands[0]).toContain("=comment=omvi:" + customer.code);
    expect(sync.commands[0]).toContain("=password=***");
    expect(sim.commands().length).toBe(before);
    const blocked = await j(admin(`/api/network/subscriptions/${sub.id}/preview?action=disable_secret`));
    expect(blocked).toMatchObject({ allowed: false });
    expect((await admin(`/api/network/subscriptions/${sub.id}/preview?action=reboot`)).status).toBe(400);
  });

  it("fromRouter: membaca router (hanya baca) dan menolak secret yang belum diadopsi; adopsi menampilkan selisih komentar", async () => {
    const r = await makeRouter({ password: sim.clientOptions().password });
    await setMikrotik({ dryRun: true, defaultRouterId: r.id });
    const { sub, customer } = await makeSub("isolated");
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "PAKET-10M", comment: "Pelanggan Contoh" });

    const baseline = sim.commands().length;
    const isolate = await j(noc(`/api/network/subscriptions/${sub.id}/preview?action=isolate&fromRouter=true`));
    expect(isolate).toMatchObject({ fromRouter: true, readError: null, outcome: { status: "failed", errorCode: "not_managed" }, commands: [] });
    expect(isolate.detail).toContain("belum dikelola ERP");

    const adopt = await j(noc(`/api/network/subscriptions/${sub.id}/preview?action=adopt_secret&fromRouter=true`));
    expect(adopt.outcome.status).toBe("ok");
    expect(adopt.changes).toEqual([{ field: "comment", before: "Pelanggan Contoh", after: `omvi:${customer.code} Pelanggan Contoh` }]);
    expect(adopt.commands).toHaveLength(1);
    // Router tidak berubah sama sekali
    expect(sim.secret(sub.pppoeUsername)).toMatchObject({ comment: "Pelanggan Contoh", profile: "PAKET-10M" });
    expect(sim.commands().slice(baseline).filter((w) => !/\/print$|^\/login$|^\/quit$/.test(w[0]!))).toEqual([]);

    // Router tak terjangkau: pratinjau jatuh ke data sintetis dengan keterangan
    await db.update(networkDevices).set({ apiPort: 1 }).where(eq(networkDevices.id, r.id));
    const down = await j(noc(`/api/network/subscriptions/${sub.id}/preview?action=isolate&fromRouter=true`));
    expect(down.fromRouter).toBe(false);
    expect(down.readError).toContain("tidak bisa dibaca");
    await setMikrotik({ dryRun: true, defaultRouterId: null });
  });
});

describe("enqueueNetworkAction (kontrak untuk modul lain)", () => {
  it("memasukkan job lengkap dan tidak pernah melempar error", async () => {
    const { sub } = await makeSub("isolated");
    await expect(enqueueNetworkAction({ action: "isolate", subscriptionId: sub.id, reason: "overdue" })).resolves.toBeUndefined();
    await expect(enqueueNetworkAction({ action: "restore", subscriptionId: sub.id, reason: "payment", actorUserId: userIds.get("kasir") })).resolves.toBeUndefined();
    expect(transport.jobs).toMatchObject([
      { action: "isolate", subscriptionId: sub.id, reason: "overdue", actorUserId: null },
      { action: "restore", subscriptionId: sub.id, reason: "payment", actorUserId: userIds.get("kasir") },
    ]);
    expect(transport.jobs[0]!.requestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("input rusak atau antrean mati tidak melempar error", async () => {
    await expect(enqueueNetworkAction({ action: "format" as never, subscriptionId: "bukan-uuid", reason: "manual" })).resolves.toBeUndefined();
    expect(transport.jobs).toHaveLength(0);
    const { sub } = await makeSub("terminated");
    transport.failWith = "antrean mati";
    await expect(enqueueNetworkAction({ action: "disable_secret", subscriptionId: sub.id, reason: "manual" })).resolves.toBeUndefined();
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, sub.id));
    expect(audit[0]).toMatchObject({ action: "network.disable_secret" });
    expect(JSON.stringify(audit[0]!.after)).toContain("antrean mati");
  });
});

describe("pemicu sinkron secret dari endpoint layanan", () => {
  it("ganti paket memicu sync_secret (tanpa password); ganti/buat ulang password PPPoE TIDAK mendorong password ke router", async () => {
    const { sub } = await makeSub("active");
    const [other] = await db.insert(packages).values({ name: `Paket Lain ${Date.now() % 1_000_000}`, speedMbps: 20, price: 200_000, mikrotikProfile: "PAKET-20M" }).returning();
    createdPackages.push(other!.id);
    const res = await admin(`/api/subscriptions/${sub.id}`, { method: "PATCH", body: { packageId: other!.id } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(transport.jobs).toMatchObject([{ action: "sync_secret", subscriptionId: sub.id, actorUserId: userIds.get("admin") }]);
    expect(transport.jobs[0]!.syncPassword).toBeUndefined();

    transport.jobs.length = 0;
    // Password manual hanya owner/super admin (keputusan owner); admin memakai "buat ulang password"
    const pw = await owner(`/api/subscriptions/${sub.id}/pppoe-password`, { method: "PUT", body: { password: "sandiujisandiuji" } });
    expect(pw.status, await pw.clone().text()).toBe(200);
    // Router dan ONU harus diselaraskan bersamaan: tidak ada job otomatis, hanya flag pppoeSyncPending
    expect(transport.jobs).toHaveLength(0);

    transport.jobs.length = 0;
    const regen = await admin(`/api/subscriptions/${sub.id}/pppoe-password/regenerate`, { method: "POST" });
    expect(regen.status, await regen.clone().text()).toBe(200);
    expect(transport.jobs).toHaveLength(0);
    const [flagged] = await db.select({ pending: subscriptions.pppoeSyncPending }).from(subscriptions).where(eq(subscriptions.id, sub.id));
    expect(flagged!.pending).toBe(true);

    // Menghapus password tidak memicu apa pun; layanan berhenti tidak memicu
    transport.jobs.length = 0;
    await owner(`/api/subscriptions/${sub.id}/pppoe-password`, { method: "PUT", body: { password: null } });
    expect(transport.jobs).toHaveLength(0);
  });
});

describe("rekonsiliasi MikroTik", () => {
  it("membandingkan secret & sesi router dengan layanan ERP; hanya membaca", async () => {
    const r = await makeRouter({ password: sim.clientOptions().password });
    const ok = await makeSub("active");
    const lama = await makeSub("active"); // secret ada tetapi belum diadopsi
    const salahProfil = await makeSub("isolated"); // diadopsi, profil masih paket
    const tanpaSecret = await makeSub("active");
    const berhenti = await makeSub("terminated");
    const ganda = await makeSub("active");
    sim.addSecret({ name: ok.sub.pppoeUsername, profile: "PAKET-10M", comment: `omvi:${ok.customer.code}` });
    sim.addSecret({ name: lama.sub.pppoeUsername, profile: "PAKET-10M", comment: "Pelanggan Contoh" });
    sim.addSecret({ name: salahProfil.sub.pppoeUsername, profile: "PAKET-10M", comment: `omvi:${salahProfil.customer.code}` });
    sim.addSecret({ name: berhenti.sub.pppoeUsername, profile: "PAKET-10M", comment: `omvi:${berhenti.customer.code}` });
    sim.addSecret({ name: "sisa-tanpa-pelanggan", profile: "PAKET-10M" });
    for (let i = 0; i < 2; i++) sim.addSecret({ name: ganda.sub.pppoeUsername, profile: "PAKET-10M", comment: `omvi:${ganda.customer.code}`, allowDuplicate: true });
    sim.connectSession(berhenti.sub.pppoeUsername);
    const baseline = sim.commands().length;

    const res = await j(noc(`/api/network/reconciliation?routerId=${r.id}`));
    expect(res.router).toMatchObject({ id: r.id, hasPassword: true });
    expect(JSON.stringify(res)).not.toMatch(/passwordEnc|sandi/);
    const kinds = (username: string) => res.issues.filter((i: { username: string }) => i.username === username).map((i: { kind: string; fix: string | null }) => [i.kind, i.fix]);
    expect(kinds(ok.sub.pppoeUsername)).toEqual([]);
    expect(kinds(lama.sub.pppoeUsername)).toEqual([["unmanaged_secret", "adopt_secret"]]);
    expect(kinds(salahProfil.sub.pppoeUsername)).toEqual([["profile_mismatch", "isolate"]]);
    expect(kinds(tanpaSecret.sub.pppoeUsername)).toEqual([["customer_without_secret", "sync_secret"]]);
    expect(kinds(berhenti.sub.pppoeUsername)).toEqual([["terminated_online", "disable_secret"]]);
    expect(kinds(ganda.sub.pppoeUsername)).toEqual([["duplicate_secret", null]]);
    expect(kinds("sisa-tanpa-pelanggan")).toEqual([["secret_without_customer", null]]);
    expect(res.summary.byKind.unmanaged_secret).toBeGreaterThanOrEqual(1);

    // Hanya perintah baca yang dikirim ke router (read-only walau dry-run/live)
    const sent = sim.commands().slice(baseline).map((w) => w[0]!);
    expect(sent.filter((p) => p !== "/login" && p !== "/quit" && !p.endsWith("/print"))).toEqual([]);
    expect(sent).toContain("/ppp/secret/print");
    expect(sent).toContain("/ppp/active/print");
  });

  it("RBAC, router tidak ada, router mati, dan tanpa router PPPoE", async () => {
    expect((await kasir("/api/network/reconciliation")).status).toBe(403);
    expect((await noc(`/api/network/reconciliation?routerId=${crypto.randomUUID()}`)).status).toBe(404);
    expect((await noc("/api/network/reconciliation?routerId=bukan-uuid")).status).toBe(400);

    const dead = await RouterOsSimulator.start();
    const port = dead.port;
    await dead.close();
    const down = await makeRouter({ apiPort: port, password: "apa-saja" });
    const res = await noc(`/api/network/reconciliation?routerId=${down.id}`);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "connection_failed" });
  });
});
