/**
 * Uji endpoint baca NOC (/api/noc/*) terhadap database uji `<db>_test`.
 * Data fiktif; sampel time-series dimasukkan langsung ke tabel (poller tidak dijalankan di sini).
 * Status perangkat dibaca dari Valkey dengan prefix khusus tes (NOC_KEY_PREFIX di vitest.config.ts).
 */
import { nocKeys, type NocDeviceHealth, type NocPollStatus } from "@omvi/core";
import { eq, inArray, sql } from "@omvi/db";
import {
  customers,
  networkDevices,
  olts,
  onuOptical,
  onuStateSamples,
  packages,
  settings,
  staff,
  staffRoles,
  subscriptions,
  trafficSamples,
} from "@omvi/db/schema";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env, webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { closeNocValkey } from "../src/lib/noc-status";
import { createSecretBox } from "../src/lib/secrets";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const COMMUNITY = "komunitas-rahasia-uji";
const ROUTER_PASSWORD = "rahasia-router-uji";
const responses: string[] = [];

async function login(roles: StaffRole[]): Promise<Client> {
  const email = `noc-${roles.join("-")}@test.local`;
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji NOC ${roles.join("+")}`, email, password });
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
    responses.push(`${init.method ?? "GET"} ${path} ${r.status} ${await r.clone().text()}`);
    return r;
  };
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);

let owner: Client;
let admin: Client;
let noc: Client;
let kasir: Client;
let teknisi: Client;
let sales: Client;
let redis: Redis;

let oltId: string;
let routerId: string;
let subA: string; // working, online
let subB: string; // los, offline
let subC: string; // working, tapi sampel basi
let subEnded: string; // terminated
const createdSubs: string[] = [];
const createdCustomers: string[] = [];
const keys = nocKeys(env.NOC_KEY_PREFIX);
const redisKeys: string[] = [];

async function makeSub(n: number, status: "active" | "terminated" = "active"): Promise<string> {
  const [pkg] = await db.select().from(packages).limit(1);
  const [customer] = await db
    .insert(customers)
    .values({ code: `NOCUJI${n}`, name: `Pelanggan Contoh NOC ${n}`, phone: `0812-0000-90${n}0` })
    .returning();
  createdCustomers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: customer!.id, packageId: pkg!.id, status, pppoeUsername: `noc-uji-${n}` })
    .returning();
  createdSubs.push(sub!.id);
  return sub!.id;
}

async function setRedis(key: string, value: unknown) {
  redisKeys.push(key);
  await redis.set(key, JSON.stringify(value), "EX", 120);
}

beforeAll(async () => {
  [owner, admin, noc, kasir, teknisi, sales] = await Promise.all([
    login(["owner"]),
    login(["admin"]),
    login(["noc"]),
    login(["kasir"]),
    login(["teknisi"]),
    login(["sales"]),
  ]);
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  redis.on("error", () => {});

  const [olt] = await db
    .insert(olts)
    .values({ name: "OLT Contoh NOC", mgmtHost: "192.0.2.10", snmpCommunityEnc: box.encrypt(COMMUNITY) })
    .returning();
  oltId = olt!.id;
  const [router] = await db
    .insert(networkDevices)
    .values({ name: "Router Contoh NOC", host: "192.0.2.20", username: "api-uji", passwordEnc: box.encrypt(ROUTER_PASSWORD) })
    .returning();
  routerId = router!.id;

  subA = await makeSub(1);
  subB = await makeSub(2);
  subC = await makeSub(3);
  subEnded = await makeSub(4, "terminated");

  await db.insert(onuStateSamples).values([
    // subA: working lalu tetap working
    { time: ago(30 * MIN), subscriptionId: subA, state: "working" },
    { time: ago(1 * MIN), subscriptionId: subA, state: "working" },
    // subB: working -> los (perubahan status)
    { time: ago(20 * MIN), subscriptionId: subB, state: "working" },
    { time: ago(2 * MIN), subscriptionId: subB, state: "los" },
    // subC: sampel terakhir sudah basi (lebih dari 3x interval)
    { time: ago(5 * HOUR), subscriptionId: subC, state: "working" },
    // layanan berhenti tidak ikut dihitung
    { time: ago(1 * MIN), subscriptionId: subEnded, state: "working" },
  ]);
  await db.insert(trafficSamples).values([
    { time: ago(1 * MIN), subscriptionId: subA, rxBps: 1_000_000, txBps: 200_000, online: true, ipAddress: "192.0.2.50" },
    { time: ago(1 * MIN), subscriptionId: subB, rxBps: null, txBps: null, online: false, ipAddress: null },
    { time: ago(1 * MIN), subscriptionId: subEnded, rxBps: 1, txBps: 1, online: true, ipAddress: null },
  ]);

  await setRedis(keys.poller, { enabled: true, at: new Date().toISOString(), startedAt: ago(HOUR).toISOString() });
  const okStatus: NocPollStatus = {
    status: "ok",
    message: "3 ONU terpetakan",
    at: ago(MIN).toISOString(),
    durationMs: 420,
    failures: 0,
    retryAt: null,
    lastOkAt: ago(MIN).toISOString(),
  };
  const errStatus: NocPollStatus = { ...okStatus, status: "error", message: "SNMP: tidak ada balasan (timeout)", failures: 3, retryAt: new Date(Date.now() + 5 * MIN).toISOString() };
  const health: NocDeviceHealth = {
    at: ago(MIN).toISOString(),
    uptimeSeconds: 86_400,
    description: "ZXA10 C320 (uji)",
    version: null,
    cpuLoad: null,
    freeMemory: null,
    totalMemory: null,
    boardName: null,
  };
  await setRedis(keys.status("olt", oltId), okStatus);
  await setRedis(keys.health("olt", oltId), health);
  await setRedis(keys.status("router", routerId), errStatus);
});

afterAll(async () => {
  if (redisKeys.length) await redis.del(...redisKeys);
  redis.disconnect();
  closeNocValkey();
  await db.delete(onuStateSamples).where(inArray(onuStateSamples.subscriptionId, createdSubs));
  await db.delete(onuOptical).where(inArray(onuOptical.subscriptionId, createdSubs));
  await db.delete(trafficSamples).where(inArray(trafficSamples.subscriptionId, createdSubs));
  await db.delete(subscriptions).where(inArray(subscriptions.id, createdSubs));
  await db.delete(customers).where(inArray(customers.id, createdCustomers));
  await db.delete(olts).where(eq(olts.id, oltId));
  await db.delete(networkDevices).where(eq(networkDevices.id, routerId));
  await db.delete(settings).where(eq(settings.key, "noc_snmp_profile"));
  await pool.end();
});

describe("NOC: hak akses", () => {
  const paths = () => [
    "/api/noc/summary",
    "/api/noc/state-changes",
    `/api/noc/subscriptions/${subA}/optical`,
    `/api/noc/subscriptions/${subA}/traffic`,
    `/api/noc/subscriptions/${subA}/state`,
  ];

  it("role noc, admin, owner boleh membaca", async () => {
    for (const client of [noc, admin, owner]) {
      for (const path of paths()) expect((await client(path)).status, path).toBe(200);
    }
  });

  it("kasir, teknisi, sales ditolak (403)", async () => {
    for (const client of [kasir, teknisi, sales]) {
      for (const path of paths()) expect((await client(path)).status, path).toBe(403);
    }
  });

  it("tanpa login ditolak (401)", async () => {
    for (const path of paths()) expect((await app.request(path)).status, path).toBe(401);
  });

  it("semua endpoint hanya membaca (POST/PUT/DELETE tidak ada)", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const res = await noc("/api/noc/summary", { method, body: {} });
      expect([404, 405]).toContain(res.status);
    }
  });
});

describe("NOC: ringkasan", () => {
  it("menghitung ONU per status dari sampel terbaru, tanpa sampel basi & layanan berhenti", async () => {
    const data = await j(noc("/api/noc/summary"));
    expect(data.onu.total).toBe(2);
    expect(data.onu.byState.working).toBe(1);
    expect(data.onu.byState.los).toBe(1);
    expect(data.onu.byState.offline).toBe(0);
    expect(Object.keys(data.onu.byState)).toContain("dying_gasp");
    expect(data.onu.lastSampleAt).toEqual(expect.any(String));
  });

  it("PPPoE online vs offline vs layanan aktif", async () => {
    const data = await j(noc("/api/noc/summary"));
    expect(data.pppoe.online).toBe(1);
    expect(data.pppoe.offline).toBe(1);
    // subA, subB, subC aktif (subEnded berhenti); data lain di database uji tidak dihitung terpisah
    expect(data.pppoe.activeSubscriptions).toBeGreaterThanOrEqual(3);
  });

  it("status poller & perangkat dari Valkey (ok, error + backoff)", async () => {
    const data = await j(noc("/api/noc/summary"));
    expect(data.poller.statusAvailable).toBe(true);
    expect(data.poller.running).toBe(true);
    // 'enabled' = pengaturan Pengaturan > NOC (bawaan nonaktif), bukan heartbeat
    expect(data.poller.enabled).toBe(false);
    const olt = data.devices.find((d: any) => d.id === oltId);
    expect(olt).toMatchObject({ kind: "olt", name: "OLT Contoh NOC", configured: true });
    expect(olt.lastPoll.status).toBe("ok");
    expect(olt.health.description).toBe("ZXA10 C320 (uji)");
    const router = data.devices.find((d: any) => d.id === routerId);
    expect(router.kind).toBe("router");
    expect(router.lastPoll).toMatchObject({ status: "error", failures: 3 });
    expect(router.health).toBeNull();
  });

  it("tidak pernah membocorkan kredensial perangkat", async () => {
    await noc("/api/noc/summary");
    for (const text of responses) {
      expect(text).not.toContain(COMMUNITY);
      expect(text).not.toContain(ROUTER_PASSWORD);
      expect(text).not.toMatch(/Enc"/);
    }
  });

  it("pengaturan poller bawaan: nonaktif", async () => {
    // Pengaturan 'noc' di-seed nonaktif; heartbeat Valkey fiktif di atas tidak mengubah pengaturan
    const row = await db.select().from(settings).where(eq(settings.key, "noc"));
    expect(row[0]?.value).toMatchObject({ enabled: false });
    const data = await j(noc("/api/noc/summary"));
    expect(data.poller).toMatchObject({ onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300 });
  });
});

describe("NOC: perubahan status terbaru, pencarian jendela bertahap", () => {
  let subD: string; // working (3 jam lalu) -> los (50 menit lalu): pembanding ada di luar jendela 1 jam
  let subE: string; // working (31 jam lalu) -> los (30 jam lalu): di luar jendela 24 jam

  beforeAll(async () => {
    subD = await makeSub(5);
    subE = await makeSub(6);
    await db.insert(onuStateSamples).values([
      { time: ago(3 * HOUR), subscriptionId: subD, state: "working" },
      { time: ago(50 * MIN), subscriptionId: subD, state: "los" },
      { time: ago(31 * HOUR), subscriptionId: subE, state: "working" },
      { time: ago(30 * HOUR), subscriptionId: subE, state: "los" },
    ]);
  });

  it("perubahan pada sampel pertama sebuah jendela tetap terdeteksi dan urutannya terbaru dulu", async () => {
    const list = await j(noc("/api/noc/state-changes?limit=2"));
    expect(list).toHaveLength(2);
    expect(list.map((x: any) => x.subscriptionId)).toEqual([subB, subD]);
    expect(list[1]).toMatchObject({ previousState: "working", state: "los" });
  });

  it("jendela terakhir diberi sampel pembanding: perubahan pada sampel pertama jendela ikut terdeteksi", async () => {
    // hours=1: subD hanya punya satu sampel (los, 50 menit lalu) di dalam jendela; pembandingnya 3 jam lalu
    const list = await j(noc("/api/noc/state-changes?hours=1&limit=200"));
    const d = list.find((x: any) => x.subscriptionId === subD);
    expect(d).toMatchObject({ previousState: "working", state: "los" });
  });

  it("jendela melebar sampai jam yang diminta, tidak lebih", async () => {
    const day = await j(noc("/api/noc/state-changes?hours=24&limit=200"));
    expect(day.some((x: any) => x.subscriptionId === subE)).toBe(false);
    const wide = await j(noc("/api/noc/state-changes?hours=48&limit=200"));
    expect(wide.some((x: any) => x.subscriptionId === subE)).toBe(true);
    const times = wide.map((x: any) => Date.parse(x.time));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
});

describe("NOC: perubahan status terbaru", () => {
  it("menampilkan perpindahan status dengan identitas pelanggan", async () => {
    const list = await j(noc("/api/noc/state-changes"));
    const mine = list.filter((x: any) => x.subscriptionId === subB);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ previousState: "working", state: "los", customer: { code: "NOCUJI2", name: "Pelanggan Contoh NOC 2" } });
    expect(list.some((x: any) => x.subscriptionId === subA)).toBe(false);
  });

  it("validasi parameter", async () => {
    expect((await noc("/api/noc/state-changes?hours=0")).status).toBe(400);
    expect((await noc("/api/noc/state-changes?hours=100")).status).toBe(400);
    expect((await noc("/api/noc/state-changes?limit=500")).status).toBe(400);
    expect((await noc("/api/noc/state-changes?hours=1&limit=5")).status).toBe(200);
  });
});

describe("NOC: riwayat redaman per layanan", () => {
  beforeAll(async () => {
    const rows = [];
    // 3 sampel mentah dalam 1 jam terakhir
    for (const [i, rx] of [-20.5, -21, -22].entries()) {
      rows.push({ time: ago((3 - i) * 10 * MIN), subscriptionId: subA, onuRxDbm: rx, oltRxDbm: rx - 2, onuTxDbm: 2.5 });
    }
    // 10 hari lalu: 2 sampel dalam satu jam yang sama. Diratakan ke awal jam supaya
    // selisih 5 menit tidak terbelah ke dua bucket bila tes jalan di menit :55-:05.
    const base = Math.floor((Date.now() - 10 * DAY) / HOUR) * HOUR;
    rows.push({ time: new Date(base), subscriptionId: subA, onuRxDbm: -24, oltRxDbm: -26, onuTxDbm: null });
    rows.push({ time: new Date(base + 5 * MIN), subscriptionId: subA, onuRxDbm: -26, oltRxDbm: -28, onuTxDbm: null });
    await db.insert(onuOptical).values(rows);
  });

  it("rentang <= 2 hari: data mentah", async () => {
    const data = await j(noc(`/api/noc/subscriptions/${subA}/optical`));
    expect(data.resolution).toBe("raw");
    expect(data.points).toHaveLength(3);
    expect(data.points[0]).toMatchObject({ onuRxDbm: -20.5, oltRxDbm: -22.5, onuTxDbm: 2.5 });
    // urut naik menurut waktu
    const times = data.points.map((p: any) => Date.parse(p.time));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("rentang 2-14 hari: rata-rata per jam dengan min/max", async () => {
    const from = ago(12 * DAY).toISOString();
    const data = await j(noc(`/api/noc/subscriptions/${subA}/optical?from=${encodeURIComponent(from)}`));
    expect(data.resolution).toBe("1h");
    const old = data.points.find((p: any) => p.samples === 2);
    expect(old).toBeDefined();
    expect(old.onuRxDbm).toBe(-25);
    expect(old.onuRxMinDbm).toBe(-26);
    expect(old.onuRxMaxDbm).toBe(-24);
    expect(old.oltRxMinDbm).toBe(-28);
  });

  it("rentang lebih panjang memakai bucket lebih besar", async () => {
    const from = ago(30 * DAY).toISOString();
    const data = await j(noc(`/api/noc/subscriptions/${subA}/optical?from=${encodeURIComponent(from)}`));
    expect(data.resolution).toBe("6h");
    const total = data.points.reduce((n: number, p: any) => n + p.samples, 0);
    expect(total).toBe(5);
  });

  it("from/to eksplisit memfilter rentang", async () => {
    // Satu titik acuan waktu: dua panggilan ago() terpisah bisa berselisih 1 ms
    // sehingga rentang melewati batas 2 hari dan resolusi berubah menjadi "1h".
    const now = Date.now();
    const from = new Date(now - 11 * DAY).toISOString();
    const to = new Date(now - 9 * DAY).toISOString();
    const data = await j(noc(`/api/noc/subscriptions/${subA}/optical?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    expect(data.resolution).toBe("raw");
    expect(data.points).toHaveLength(2);
  });

  it("validasi: format waktu, urutan, rentang maksimum, layanan tidak ada", async () => {
    const base = `/api/noc/subscriptions/${subA}/optical`;
    expect((await noc(`${base}?from=kemarin`)).status).toBe(400);
    const now = new Date().toISOString();
    const earlier = ago(HOUR).toISOString();
    expect((await noc(`${base}?from=${encodeURIComponent(now)}&to=${encodeURIComponent(earlier)}`)).status).toBe(400);
    expect((await noc(`${base}?from=${encodeURIComponent(ago(500 * DAY).toISOString())}`)).status).toBe(400);
    expect((await noc(`/api/noc/subscriptions/00000000-0000-4000-8000-000000000000/optical`)).status).toBe(404);
    expect((await noc(`/api/noc/subscriptions/bukan-uuid/optical`)).status).toBe(400);
  });
});

describe("NOC: riwayat traffic per layanan", () => {
  beforeAll(async () => {
    const rows = [];
    // 3 sampel mentah dalam 1 jam terakhir (subA)
    for (const [i, bps] of [1_000_000, 3_000_000].entries()) {
      rows.push({ time: ago((i + 2) * 10 * MIN), subscriptionId: subA, rxBps: bps, txBps: bps / 10, online: true, ipAddress: "192.0.2.50" });
    }
    // 5 hari lalu: 4 sampel di satu jam (3 online, 1 offline) untuk agregat per jam
    const base = Math.floor((Date.now() - 5 * DAY) / HOUR) * HOUR;
    for (const [i, online] of [true, true, true, false].entries()) {
      rows.push({
        time: new Date(base + i * 10 * MIN),
        subscriptionId: subA,
        rxBps: online ? (i + 1) * 1_000_000 : null,
        txBps: online ? (i + 1) * 100_000 : null,
        online,
        ipAddress: online ? "192.0.2.50" : null,
      });
    }
    await db.insert(trafficSamples).values(rows);
    // Agregat berkala belum jalan di database uji: materialisasi rentang uji secara manual
    await pool.query(`call refresh_continuous_aggregate('traffic_hourly', now() - interval '7 days', now() - interval '2 days')`);
  });

  it("rentang <= 2 hari: data mentah dengan IP & status online", async () => {
    const data = await j(noc(`/api/noc/subscriptions/${subA}/traffic`));
    expect(data.resolution).toBe("raw");
    expect(data.points.length).toBe(3); // 1 dari beforeAll global + 2 di atas
    expect(data.points.at(-1)).toMatchObject({ online: true, rxBps: 1_000_000, txBps: 200_000, ipAddress: "192.0.2.50" });
  });

  it("rentang > 2 hari: agregat per jam (rata-rata, maks, rasio online)", async () => {
    const from = ago(6 * DAY).toISOString();
    const data = await j(noc(`/api/noc/subscriptions/${subA}/traffic?from=${encodeURIComponent(from)}`));
    expect(data.resolution).toBe("1h");
    const hour = data.points.find((p: any) => p.samples === 4);
    expect(hour).toBeDefined();
    expect(hour.rxBps).toBe(2_000_000); // rata-rata 1,2,3 juta (offline null diabaikan)
    expect(hour.rxBpsMax).toBe(3_000_000);
    expect(hour.txBpsMax).toBe(300_000);
    expect(hour.onlineRatio).toBe(0.75);
    // jam berjalan (belum dimaterialisasi) dihitung dari data mentah
    const tail = data.points.at(-1);
    expect(Date.parse(tail.time)).toBeGreaterThan(Date.now() - 2 * HOUR);
  });

  it("validasi parameter sama dengan redaman", async () => {
    expect((await noc(`/api/noc/subscriptions/${subA}/traffic?to=bukan-waktu`)).status).toBe(400);
    expect((await noc(`/api/noc/subscriptions/00000000-0000-4000-8000-000000000000/traffic`)).status).toBe(404);
  });
});

describe("NOC: riwayat status per layanan", () => {
  it("hanya titik perubahan + status terakhir", async () => {
    await db.insert(onuStateSamples).values([
      { time: ago(50 * MIN), subscriptionId: subB, state: "working" },
      { time: ago(40 * MIN), subscriptionId: subB, state: "working" },
    ]);
    const from = ago(HOUR).toISOString();
    const data = await j(noc(`/api/noc/subscriptions/${subB}/state?from=${encodeURIComponent(from)}`));
    expect(data.changes.map((c: any) => c.state)).toEqual(["working", "los"]);
    expect(data.latest.state).toBe("los");
  });

  it("tanpa data: latest null", async () => {
    const data = await j(noc(`/api/noc/subscriptions/${subEnded}/state?from=${encodeURIComponent(ago(10 * MIN).toISOString())}&to=${encodeURIComponent(ago(5 * MIN).toISOString())}`));
    expect(data.changes).toEqual([]);
    expect(data.latest).toBeNull();
  });
});

describe("NOC: pengaturan poller & override profil SNMP", () => {
  it("pengaturan noc divalidasi (batas interval)", async () => {
    const bad = await owner("/api/settings/noc", {
      method: "PUT",
      body: { enabled: false, onuStateIntervalSec: 5, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 3000, maxConcurrentDevices: 2 },
    });
    expect(bad.status).toBe(400);
    expect((await noc("/api/settings/noc", { method: "PUT", body: {} })).status).toBe(403);
  });

  it("noc_snmp_profile: override valid disimpan, tidak valid ditolak", async () => {
    const ok = await owner("/api/settings/noc_snmp_profile", {
      method: "PUT",
      body: { C320: { onuRxPower: { scale: 0.002, offset: -30 }, verified: true } },
    });
    expect(ok.status).toBe(200);
    for (const body of [{ C999: {} }, { C320: { bogus: 1 } }, { C320: { onuRxPower: { oid: "bukan-oid" } } }, { C320: { verified: "ya" } }]) {
      const res = await owner("/api/settings/noc_snmp_profile", { method: "PUT", body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const stored = await db.select().from(settings).where(eq(settings.key, "noc_snmp_profile"));
    expect(stored[0]?.value).toEqual({ C320: { onuRxPower: { scale: 0.002, offset: -30 }, verified: true } });
    expect((await admin("/api/settings/noc_snmp_profile", { method: "PUT", body: {} })).status).toBe(403);
  });
});

// Pastikan SQL mentah di rute memakai parameter, bukan menyambung string
describe("NOC: keamanan input", () => {
  it("parameter berisi SQL tidak mengubah hasil (ditolak validator)", async () => {
    const res = await noc(`/api/noc/subscriptions/${subA}/optical?from=${encodeURIComponent("2026-01-01'; drop table onu_optical; --")}`);
    expect(res.status).toBe(400);
    const { rows } = await db.execute<{ n: number }>(sql`select count(*)::int as n from onu_optical`);
    expect(rows[0]?.n).toBeGreaterThan(0);
  });
});
