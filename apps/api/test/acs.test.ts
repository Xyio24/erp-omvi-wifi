/**
 * Uji API GenieACS (TR-069): pengaturan, kredensial NBI terenkripsi, daftar perangkat, penautan manual, dan aksi per
 * layanan. Antrean = transport memori (tanpa Valkey) dan TIDAK ada koneksi ke GenieACS: worker tidak dijalankan di sini
 * (lihat apps/worker/test/acs-actions.test.ts untuk eksekusi terhadap NBI palsu di 127.0.0.1).
 * Data fiktif: email *@test.local, "Pelanggan Contoh", SN ZTEG0000xxxx.
 */
import type { AcsSnapshot } from "@omvi/core";
import { and, eq, inArray } from "@omvi/db";
import { acsActionRuns, acsDevices, auditLogs, customers, packages, settings, subscriptions } from "@omvi/db/schema";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { createSecretBox } from "../src/lib/secrets";
import { ACS_CREDENTIALS_KEY } from "@omvi/core";
import { memoryAcsTransport, type MemoryAcsTransport } from "../src/services/acs";
import { loginAs, type Client } from "./auth-helpers";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const NBI_PASSWORD = "sandi-nbi-uji-77";
const NEW_WIFI_PASSWORD = "WifiBaru-Uji-123";

let owner: Client, superAdmin: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client, sales: Client;
let queue: MemoryAcsTransport;
const responses: string[] = [];
let n = 0;

const created = { subs: [] as string[], customers: [] as string[], packages: [] as string[], devices: [] as string[] };

async function setSetting(key: string, value: Record<string, unknown>) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
const ACS_ON = { enabled: true, nbiUrl: "http://127.0.0.1:7557", refreshMinutes: 15, staleInformHours: 24, liveWrites: false, wifiChangeVia: "olt" };
const ACS_OFF = { ...ACS_ON, enabled: false, nbiUrl: "" };

const snapshot = (over: Partial<AcsSnapshot> = {}): AcsSnapshot => ({
  dataModel: "tr098",
  manufacturer: "ZTE",
  oui: "00259E",
  productClass: "F670L",
  serialNumber: "ZTEG00000002",
  softwareVersion: "V9.0.10P2N8",
  hardwareVersion: "V9.0",
  uptimeSec: 7200,
  wifi: [
    { index: 1, band: "2.4", ssid: "Contoh-2G", enabled: true, channel: 1, standard: "b,g,n", clientCount: 1 },
    { index: 5, band: "5", ssid: "Contoh-5G", enabled: true, channel: 36, standard: "a,n,ac", clientCount: 0 },
  ],
  wan: [{ name: "pppoe", kind: "pppoe", status: "Connected", connected: true, username: "contoh@omvi.test", externalIp: "192.0.2.10", uptimeSec: 100, lastError: null }],
  hosts: [{ mac: "02:00:00:00:00:A1", ip: "192.168.1.10", name: "hp-contoh", medium: "wifi", active: true }],
  hostCount: 1,
  optical: null,
  ...over,
});

async function addDevice(over: Partial<typeof acsDevices.$inferInsert> = {}) {
  const tag = `${Date.now() % 1_000_000}${++n}`;
  const [d] = await db
    .insert(acsDevices)
    .values({
      acsId: `00259E-F670L-ZTEG${tag.padStart(8, "0")}`,
      manufacturer: "ZTE",
      productClass: "F670L",
      serialNumber: `ZTEG${tag.padStart(8, "0")}`,
      lastInformAt: new Date(),
      snapshot: snapshot(),
      ...over,
    })
    .returning();
  created.devices.push(d!.id);
  return d!;
}

async function addSub(over: Partial<typeof subscriptions.$inferInsert> = {}) {
  const tag = `${Date.now() % 1_000_000}${++n}`;
  const [pkg] = await db.insert(packages).values({ name: `Paket ACS ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: "PAKET-10M" }).returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `ACS${tag}`, name: "Pelanggan Contoh" }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db.insert(subscriptions).values({ customerId: customer!.id, packageId: pkg!.id, status: "active", pppoeUsername: `acs${tag}`, ...over }).returning();
  created.subs.push(sub!.id);
  return { sub: sub!, customer: customer! };
}

const audits = (action: string) => db.select().from(auditLogs).where(eq(auditLogs.action, action));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TrackedResponse = Omit<Response, "json"> & { json(): Promise<any> };

async function track(client: Client, path: string, init?: { method?: string; body?: unknown }): Promise<TrackedResponse> {
  const res = await client(path, init);
  responses.push(`${init?.method ?? "GET"} ${path} ${res.status} ${await res.clone().text()}`);
  return res;
}

beforeAll(async () => {
  [owner, superAdmin, admin, noc, kasir, teknisi, sales] = await Promise.all([
    loginAs("acs-owner@test.local", ["owner"]),
    loginAs("acs-super@test.local", ["super_admin"]),
    loginAs("acs-admin@test.local", ["admin"]),
    loginAs("acs-noc@test.local", ["noc"]),
    loginAs("acs-kasir@test.local", ["kasir"]),
    loginAs("acs-teknisi@test.local", ["teknisi"]),
    loginAs("acs-sales@test.local", ["sales"]),
  ]);
  queue = memoryAcsTransport();
});

beforeEach(async () => {
  queue.jobs.length = 0;
  queue.failWith = null;
  await setSetting("genieacs", ACS_OFF);
});

afterEach(async () => {
  await db.delete(settings).where(eq(settings.key, ACS_CREDENTIALS_KEY));
  if (created.subs.length) {
    await db.delete(acsActionRuns).where(inArray(acsActionRuns.subscriptionId, created.subs));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
  }
  if (created.devices.length) {
    await db.delete(acsActionRuns).where(inArray(acsActionRuns.deviceId, created.devices));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.devices));
    await db.delete(acsDevices).where(inArray(acsDevices.id, created.devices));
  }
  await db.delete(acsActionRuns);
  await db.delete(auditLogs).where(eq(auditLogs.entityType, "acs"));
  if (created.subs.length) await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  for (const list of Object.values(created)) list.length = 0;
});

afterAll(async () => {
  await setSetting("genieacs", ACS_OFF);
  // Rahasia tidak boleh bocor di respons mana pun
  for (const r of responses) {
    expect(r).not.toContain(NBI_PASSWORD);
    expect(r).not.toContain(NEW_WIFI_PASSWORD);
    expect(r).not.toMatch(/Enc"|secretPayload|passwordEnc|usernameEnc/);
  }
  await pool.end();
});

describe("RBAC", () => {
  it("wajib login; teknisi/kasir/sales ditolak; admin, noc, owner, super_admin diizinkan", async () => {
    const anon = await (await import("../src/app")).app.request("/api/acs/status");
    expect(anon.status).toBe(401);
    const dev = await addDevice();
    const { sub } = await addSub();
    const reads = ["/api/acs/status", "/api/acs/devices", `/api/acs/devices/${dev.id}`, "/api/acs/runs", `/api/acs/subscriptions/${sub.id}`, "/api/acs/link-candidates?q=ab"];
    for (const client of [teknisi, kasir, sales]) {
      for (const path of reads) expect((await client(path)).status, path).toBe(403);
      for (const path of ["/api/acs/test", "/api/acs/sync", `/api/acs/subscriptions/${sub.id}/refresh`, `/api/acs/subscriptions/${sub.id}/reboot`, `/api/acs/subscriptions/${sub.id}/wifi`]) {
        expect((await client(path, { method: "POST", body: { ssid: "x" } })).status, path).toBe(403);
      }
      expect((await client(`/api/acs/devices/${dev.id}/link`, { method: "PUT", body: { subscriptionId: sub.id } })).status).toBe(403);
    }
    for (const client of [admin, noc, owner, superAdmin]) for (const path of reads) expect((await client(path)).status, path).toBe(200);
    expect(queue.jobs).toHaveLength(0);
  });

  it("kredensial NBI dan pengaturan genieacs hanya owner/super_admin", async () => {
    for (const client of [admin, noc, kasir, teknisi, sales]) {
      expect((await client("/api/acs/credentials", { method: "PUT", body: { username: "u", password: "p" } })).status).toBe(403);
      expect((await client("/api/settings/genieacs", { method: "PUT", body: ACS_ON })).status).toBe(403);
    }
    expect((await db.select().from(settings).where(eq(settings.key, ACS_CREDENTIALS_KEY))).length).toBe(0);
  });
});

describe("pengaturan genieacs", () => {
  it("bawaan seed: mati, hanya-baca, WiFi lewat OLT", async () => {
    const all = await j(owner("/api/settings"));
    expect(all.genieacs).toMatchObject({ enabled: false, liveWrites: false, wifiChangeVia: "olt" });
  });

  it("menolak NBI publik, nilai di luar batas, dan menyalakan tanpa alamat", async () => {
    for (const body of [
      { ...ACS_ON, nbiUrl: "http://8.8.8.8:7557" },
      { ...ACS_ON, nbiUrl: "https://acs.example.com" },
      { ...ACS_ON, nbiUrl: "http://user:pw@127.0.0.1:7557" },
      { ...ACS_ON, nbiUrl: "" },
      { ...ACS_ON, refreshMinutes: 1 },
      { ...ACS_ON, wifiChangeVia: "tr069" },
    ]) {
      expect((await track(owner, "/api/settings/genieacs", { method: "PUT", body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await owner("/api/settings/genieacs", { method: "PUT", body: ACS_ON })).status).toBe(200);
  });

  it("mengubah liveWrites diaudit tersendiri; baris rahasia tidak ikut GET /settings", async () => {
    await owner("/api/settings/genieacs", { method: "PUT", body: ACS_ON });
    await owner("/api/acs/credentials", { method: "PUT", body: { username: "nbi-uji", password: NBI_PASSWORD } });
    await db.insert(settings).values({ key: "genieacs_sync_state", value: { lastStatus: "ok" } }).onConflictDoNothing();
    expect((await owner("/api/settings/genieacs", { method: "PUT", body: { ...ACS_ON, liveWrites: true } })).status).toBe(200);
    expect((await audits("genieacs.live_writes_enabled")).length).toBeGreaterThan(0);
    expect((await owner("/api/settings/genieacs", { method: "PUT", body: ACS_ON })).status).toBe(200);
    expect((await audits("genieacs.live_writes_disabled")).length).toBeGreaterThan(0);
    const all = await j(track(owner, "/api/settings"));
    expect(Object.keys(all)).not.toContain(ACS_CREDENTIALS_KEY);
    expect(Object.keys(all)).not.toContain("genieacs_sync_state");
    await db.delete(settings).where(eq(settings.key, "genieacs_sync_state"));
  });
});

describe("kredensial NBI", () => {
  it("tersimpan terenkripsi, tidak pernah dikembalikan, diaudit tanpa nilai, bisa dihapus", async () => {
    const res = await j(track(owner, "/api/acs/credentials", { method: "PUT", body: { username: "nbi-uji", password: NBI_PASSWORD } }));
    expect(res).toEqual({ hasCredentials: true });
    const [row] = await db.select().from(settings).where(eq(settings.key, ACS_CREDENTIALS_KEY));
    const value = row!.value as { usernameEnc: string; passwordEnc: string };
    expect(JSON.stringify(row!.value)).not.toContain(NBI_PASSWORD);
    expect(box.decrypt(value.passwordEnc)).toBe(NBI_PASSWORD);
    expect(box.decrypt(value.usernameEnc)).toBe("nbi-uji");
    const status = await j(track(noc, "/api/acs/status"));
    expect(status.hasCredentials).toBe(true);
    const logs = await audits("genieacs.credentials_updated");
    expect(JSON.stringify(logs)).not.toContain(NBI_PASSWORD);
    expect(JSON.stringify(logs)).not.toContain("nbi-uji");

    expect(await j(superAdmin("/api/acs/credentials", { method: "PUT", body: { clear: true } }))).toEqual({ hasCredentials: false });
    expect((await j(noc("/api/acs/status"))).hasCredentials).toBe(false);
  });

  it("validasi: username/password wajib", async () => {
    for (const body of [{}, { username: "", password: "x" }, { username: "x", password: "" }, { username: "x" }, { clear: false }]) {
      expect((await owner("/api/acs/credentials", { method: "PUT", body })).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe("status & integrasi mati", () => {
  it("status: hitungan perangkat dan mode tulis dry-run", async () => {
    await setSetting("genieacs", ACS_ON);
    const linked = await addDevice({ subscriptionId: (await addSub()).sub.id });
    await addDevice();
    await addDevice({ lastInformAt: new Date(Date.now() - 48 * 3_600_000) });
    const s = await j(track(noc, "/api/acs/status"));
    expect(s.settings).toMatchObject({ enabled: true, liveWrites: false });
    expect(s.counts.total).toBeGreaterThanOrEqual(3);
    expect(s.counts.linked).toBeGreaterThanOrEqual(1);
    expect(s.counts.stale).toBeGreaterThanOrEqual(1);
    expect(s.writeMode).toBe("dry_run");
    expect(linked.id).toBeTruthy();
    await setSetting("genieacs", { ...ACS_ON, liveWrites: true });
    expect((await j(noc("/api/acs/status"))).writeMode).toBe("live");
  });

  it("integrasi mati: tes, sinkron, segarkan, reboot, WiFi ditolak 409 tanpa antrean", async () => {
    const { sub } = await addSub();
    await addDevice({ subscriptionId: sub.id });
    for (const [path, body] of [
      ["/api/acs/test", undefined],
      ["/api/acs/sync", undefined],
      [`/api/acs/subscriptions/${sub.id}/refresh`, undefined],
      [`/api/acs/subscriptions/${sub.id}/reboot`, undefined],
      [`/api/acs/subscriptions/${sub.id}/wifi`, { ssid: "Baru" }],
    ] as const) {
      const res = await track(noc, path, { method: "POST", body });
      expect(res.status, path).toBe(409);
      expect((await res.json()).error).toMatch(/belum diaktifkan/);
    }
    expect(queue.jobs).toHaveLength(0);
    expect(await db.select().from(acsActionRuns)).toHaveLength(0);
  });
});

describe("tes koneksi & sinkron", () => {
  it("mencatat run queued + audit dan memasukkan job {runId}", async () => {
    await setSetting("genieacs", ACS_ON);
    const res = await track(noc, "/api/acs/test", { method: "POST" });
    expect(res.status).toBe(202);
    const run = await res.json();
    expect(run).toMatchObject({ action: "test_connection", status: "queued", label: "Tes koneksi GenieACS" });
    expect(run).not.toHaveProperty("secretPayloadEnc");
    expect(queue.jobs.map((x) => x.data)).toEqual([{ runId: run.id }]);
    expect(queue.jobs[0]!.options.attempts).toBe(1);
    expect((await audits("acs.request.test_connection")).length).toBe(1);

    const sync = await j(admin("/api/acs/sync", { method: "POST" }));
    expect(sync.action).toBe("sync");
    expect(queue.jobs).toHaveLength(2);
  });

  it("antrean gagal: run ditandai failed", async () => {
    await setSetting("genieacs", ACS_ON);
    queue.failWith = "Valkey mati";
    const run = await j(noc("/api/acs/sync", { method: "POST" }));
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/antrean ACS/);
  });
});

describe("daftar perangkat & penautan manual", () => {
  it("filter cakupan dan pencarian; daftar tidak memuat daftar klien", async () => {
    const { sub, customer } = await addSub();
    const linked = await addDevice({ subscriptionId: sub.id, linkSource: "manual" });
    const free = await addDevice();
    const stale = await addDevice({ lastInformAt: null });
    const ids = async (qs: string) => (await j(track(noc, `/api/acs/devices?${qs}`))).map((d: { id: string }) => d.id);
    const all = await ids("scope=all");
    expect(all).toEqual(expect.arrayContaining([linked.id, free.id, stale.id]));
    expect(await ids("scope=linked")).toContain(linked.id);
    expect(await ids("scope=linked")).not.toContain(free.id);
    expect(await ids("scope=unlinked")).toEqual(expect.arrayContaining([free.id, stale.id]));
    expect(await ids("scope=unlinked")).not.toContain(linked.id);
    expect(await ids("scope=stale")).toContain(stale.id);
    expect(await ids("scope=stale")).not.toContain(free.id);
    expect(await ids(`q=${customer.code}`)).toEqual([linked.id]);
    expect(await ids(`q=${free.serialNumber}`)).toEqual([free.id]);
    expect(await ids("q=%25")).toEqual([]); // karakter khusus bukan pola
    expect((await noc("/api/acs/devices?scope=semua")).status).toBe(400);
    const row = (await j(noc(`/api/acs/devices?q=${customer.code}`)))[0];
    expect(row).toMatchObject({ ssids: ["Contoh-2G", "Contoh-5G"], hostCount: 1, wanConnected: true, customer: { code: customer.code } });
    expect(row).not.toHaveProperty("snapshot");
  });

  it("tautkan manual, tolak layanan yang sudah punya perangkat, lepas, dan audit", async () => {
    const { sub } = await addSub();
    const a = await addDevice();
    const b = await addDevice();
    const res = await track(noc, `/api/acs/devices/${a.id}/link`, { method: "PUT", body: { subscriptionId: sub.id } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ subscriptionId: sub.id, linkSource: "manual", linkConflict: null });
    expect((await audits("acs.link")).length).toBe(1);
    // layanan yang sama ke perangkat lain
    const dup = await track(noc, `/api/acs/devices/${b.id}/link`, { method: "PUT", body: { subscriptionId: sub.id } });
    expect(dup.status).toBe(409);
    // kandidat tidak memuat layanan yang sudah tertaut
    const cands = await j(noc(`/api/acs/link-candidates?q=${sub.pppoeUsername}`));
    expect(cands).toHaveLength(0);
    // lepas
    expect((await noc(`/api/acs/devices/${a.id}/link`, { method: "DELETE" })).status).toBe(200);
    const [after] = await db.select().from(acsDevices).where(eq(acsDevices.id, a.id));
    expect(after).toMatchObject({ subscriptionId: null, linkSource: null });
    expect(after!.linkConflict).toMatch(/dilepas manual/);
    expect((await noc(`/api/acs/devices/${a.id}/link`, { method: "DELETE" })).status).toBe(409);
    expect((await audits("acs.unlink")).length).toBe(1);
    // kandidat muncul lagi
    expect((await j(noc(`/api/acs/link-candidates?q=${sub.pppoeUsername}`))).map((c: { subscriptionId: string }) => c.subscriptionId)).toEqual([sub.id]);
  });

  it("validasi: layanan tidak ada 404, berhenti 409, id buruk 400, perangkat tidak ada 404", async () => {
    const dev = await addDevice();
    expect((await noc(`/api/acs/devices/${dev.id}/link`, { method: "PUT", body: { subscriptionId: crypto.randomUUID() } })).status).toBe(404);
    const { sub } = await addSub({ status: "terminated" });
    expect((await noc(`/api/acs/devices/${dev.id}/link`, { method: "PUT", body: { subscriptionId: sub.id } })).status).toBe(409);
    expect((await noc(`/api/acs/devices/${dev.id}/link`, { method: "PUT", body: { subscriptionId: "bukan-uuid" } })).status).toBe(400);
    const { sub: activeSub } = await addSub();
    expect((await noc(`/api/acs/devices/${crypto.randomUUID()}/link`, { method: "PUT", body: { subscriptionId: activeSub.id } })).status).toBe(404);
    expect((await noc(`/api/acs/devices/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await noc("/api/acs/link-candidates?q=a")).status).toBe(400);
  });
});

describe("aksi per layanan", () => {
  async function linkedSub(snap: AcsSnapshot = snapshot()) {
    const { sub, customer } = await addSub();
    const device = await addDevice({ subscriptionId: sub.id, snapshot: snap });
    await setSetting("genieacs", ACS_ON);
    return { sub, customer, device };
  }

  it("ringkasan layanan: perangkat, mode tulis, dan riwayat", async () => {
    const { sub, device } = await linkedSub();
    const info = await j(track(noc, `/api/acs/subscriptions/${sub.id}`));
    expect(info).toMatchObject({ enabled: true, wifiViaAcs: false, writeMode: "dry_run", device: { id: device.id } });
    expect(info.device.snapshot.wifi).toHaveLength(2);
    expect((await noc(`/api/acs/subscriptions/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it("segarkan: run queued untuk perangkat tertaut; layanan tanpa perangkat 409", async () => {
    const { sub, device } = await linkedSub();
    const run = await j(track(noc, `/api/acs/subscriptions/${sub.id}/refresh`, { method: "POST" }));
    expect(run).toMatchObject({ action: "refresh", status: "queued", deviceId: device.id, subscriptionId: sub.id });
    const { sub: other } = await addSub();
    expect((await noc(`/api/acs/subscriptions/${other.id}/refresh`, { method: "POST" })).status).toBe(409);
  });

  it("reboot: dry-run tercatat di audit, satu aksi tulis aktif per perangkat", async () => {
    const { sub } = await linkedSub();
    const res = await track(noc, `/api/acs/subscriptions/${sub.id}/reboot`, { method: "POST" });
    expect(res.status).toBe(202);
    const run = await res.json();
    expect(run).toMatchObject({ action: "reboot", status: "queued" });
    const [log] = await audits("acs.request.reboot");
    expect(log!.after).toMatchObject({ runId: run.id, expectedMode: "dry_run" });
    // run kedua selagi yang pertama belum selesai
    const dup = await track(noc, `/api/acs/subscriptions/${sub.id}/reboot`, { method: "POST" });
    expect(dup.status).toBe(409);
    expect((await dup.json()).error).toMatch(/Masih ada aksi ACS/);
    // setelah run pertama selesai, boleh lagi
    await db.update(acsActionRuns).set({ status: "dry_run" }).where(eq(acsActionRuns.id, run.id));
    expect((await noc(`/api/acs/subscriptions/${sub.id}/reboot`, { method: "POST" })).status).toBe(202);
    expect(queue.jobs).toHaveLength(2);
    // liveWrites menyala -> mode yang diharapkan live
    await setSetting("genieacs", { ...ACS_ON, liveWrites: true });
    await db.update(acsActionRuns).set({ status: "ok" }).where(eq(acsActionRuns.subscriptionId, sub.id));
    await noc(`/api/acs/subscriptions/${sub.id}/reboot`, { method: "POST" });
    const logs = await audits("acs.request.reboot");
    expect(logs.map((l) => (l.after as { expectedMode: string }).expectedMode).sort()).toEqual(["dry_run", "dry_run", "live"]);
  });

  it("layanan berhenti (terminated) yang masih tertaut: reboot dan WiFi ditolak 409, segarkan (baca) tetap boleh", async () => {
    const { sub } = await linkedSub();
    await setSetting("genieacs", { ...ACS_ON, wifiChangeVia: "acs" });
    await db.update(subscriptions).set({ status: "terminated" }).where(eq(subscriptions.id, sub.id));
    const reboot = await track(noc, `/api/acs/subscriptions/${sub.id}/reboot`, { method: "POST" });
    expect(reboot.status).toBe(409);
    expect((await reboot.json()).error).toMatch(/sudah berhenti/);
    const wifi = await track(noc, `/api/acs/subscriptions/${sub.id}/wifi`, { method: "POST", body: { ssid: "Baru-Contoh", band: "5" } });
    expect(wifi.status).toBe(409);
    expect(queue.jobs).toHaveLength(0);
    expect(await db.select().from(acsActionRuns).where(eq(acsActionRuns.subscriptionId, sub.id))).toHaveLength(0);
    expect((await noc(`/api/acs/subscriptions/${sub.id}/refresh`, { method: "POST" })).status).toBe(202);
  });

  it("aksi tulis menyimpan mode yang diminta di params (dipakai worker untuk menolak dry-run yang menunggu)", async () => {
    const { sub } = await linkedSub();
    const run = await j(noc(`/api/acs/subscriptions/${sub.id}/reboot`, { method: "POST" }));
    expect(run.params).toMatchObject({ acsId: expect.any(String), requestedMode: "dry_run" });
  });

  it("ganti WiFi: butuh jalur ACS; password hanya terenkripsi di baris run, tidak di respons/audit/params", async () => {
    const { sub } = await linkedSub();
    // jalur masih OLT
    const blocked = await track(noc, `/api/acs/subscriptions/${sub.id}/wifi`, { method: "POST", body: { ssid: "Baru-Contoh", password: NEW_WIFI_PASSWORD } });
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toMatch(/lewat OLT/);
    expect(queue.jobs).toHaveLength(0);

    await setSetting("genieacs", { ...ACS_ON, wifiChangeVia: "acs" });
    const res = await track(noc, `/api/acs/subscriptions/${sub.id}/wifi`, { method: "POST", body: { ssid: "Baru-Contoh", password: NEW_WIFI_PASSWORD, band: "5" } });
    expect(res.status).toBe(202);
    const run = await res.json();
    expect(run).toMatchObject({ action: "wifi", status: "queued", params: { band: "5", ssid: "Baru-Contoh", passwordChanged: true } });
    expect(JSON.stringify(run)).not.toContain(NEW_WIFI_PASSWORD);
    const [row] = await db.select().from(acsActionRuns).where(eq(acsActionRuns.id, run.id));
    expect(row!.secretPayloadEnc).toBeTruthy();
    expect(row!.secretPayloadEnc).not.toContain(NEW_WIFI_PASSWORD);
    expect(JSON.parse(box.decrypt(row!.secretPayloadEnc!))).toEqual({ password: NEW_WIFI_PASSWORD });
    expect(JSON.stringify(row!.params)).not.toContain(NEW_WIFI_PASSWORD);
    expect(JSON.stringify(await audits("acs.request.wifi"))).not.toContain(NEW_WIFI_PASSWORD);
    expect(queue.jobs).toHaveLength(1);
  });

  it("ganti WiFi: validasi input dan band yang tidak ada di ONT", async () => {
    const { sub } = await linkedSub(snapshot({ wifi: [{ index: 1, band: "2.4", ssid: "Contoh-WiFi", enabled: true, channel: 6, standard: "n", clientCount: 0 }] }));
    await setSetting("genieacs", { ...ACS_ON, wifiChangeVia: "acs" });
    const url = `/api/acs/subscriptions/${sub.id}/wifi`;
    for (const body of [{}, { password: "pendek" }, { ssid: "x".repeat(33) }, { ssid: "ok", band: "6" }, { ssid: "ok", password: "sandi\ncontoh" }]) {
      expect((await track(noc, url, { method: "POST", body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await noc(url, { method: "POST", body: { ssid: "Baru", band: "5" } })).status).toBe(422);
    expect((await noc(url, { method: "POST", body: { ssid: "Baru" } })).status).toBe(202);
  });

  it("jalur OLT untuk ganti WiFi ditutup bila WiFi dipindah ke ACS", async () => {
    const { sub } = await linkedSub();
    await setSetting("genieacs", { ...ACS_ON, wifiChangeVia: "acs" });
    const res = await noc(`/api/olt/subscriptions/${sub.id}/onu/wifi`, { method: "POST", body: { ssid: "Baru-Contoh" } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/ACS/);
  });

  it("riwayat: filter per layanan dan baca satu run tanpa rahasia", async () => {
    const { sub } = await linkedSub();
    const run = await j(noc(`/api/acs/subscriptions/${sub.id}/refresh`, { method: "POST" }));
    const list = await j(track(noc, `/api/acs/runs?subscriptionId=${sub.id}`));
    expect(list.map((r: { id: string }) => r.id)).toEqual([run.id]);
    expect((await track(noc, `/api/acs/runs/${run.id}`)).status).toBe(200);
    expect((await noc(`/api/acs/runs/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await noc("/api/acs/runs?action=hapus")).status).toBe(400);
  });
});
