/**
 * Kunci sesi OLT lintas proses (Valkey lokal, REDIS_URL): dua "proses worker" = dua instance kunci/pemroses dengan
 * koneksi Valkey masing-masing, di satu proses uji. Prefix unik per tes dan semua kunci dihapus sesudahnya (Valkey
 * dipakai bersama). OLT = simulator di 127.0.0.1. Di CI tes ini wajib jalan; di lokal dilewati bila Valkey mati.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createDb, createSecretBox, eq, inArray } from "@omvi/db";
import { auditLogs, oltActionRuns, olts, ponPorts, settings } from "@omvi/db/schema";
import { ZteOltSimulator } from "@omvi/zte/testing";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createOltActionProcessor } from "../src/olt-actions";
import { createMemoryOltLock, createValkeyOltLock, OltBusyError, OltLockLostError, type OltSessionLock, type ValkeyOltLock } from "../src/olt-lock";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

async function redisReachable(): Promise<boolean> {
  const probe = new Redis(REDIS_URL, { lazyConnect: true, connectTimeout: 1500, maxRetriesPerRequest: 0, retryStrategy: () => null });
  probe.on("error", () => {});
  try {
    await probe.connect();
    return (await probe.ping()) === "PONG";
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

const reachable = await redisReachable();
if (!reachable && process.env.CI) throw new Error(`Valkey tidak bisa dihubungi di CI (${new URL(REDIS_URL).host})`);

const { db, pool } = createDb({ max: 4, applicationName: "omvi-worker-olt-lock-test" });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const prefix = `omvi-test-oltlock-${randomUUID().slice(0, 8)}`;
let redis: Redis;
const opened: ValkeyOltLock[] = [];

/** Satu "proses worker": instance kunci dengan koneksi Valkey sendiri. */
function worker(timing: Partial<{ ttlMs: number; renewMs: number; pollMs: number; waitMs: number }> = {}): ValkeyOltLock {
  const lock = createValkeyOltLock({ url: REDIS_URL, prefix, timing: { ttlMs: 5_000, renewMs: 1_000, pollMs: 20, waitMs: 5_000, ...timing } });
  opened.push(lock);
  return lock;
}

beforeAll(() => {
  if (reachable) redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((l) => l.close()));
  if (!reachable) return;
  const found: string[] = [];
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}:*`, "COUNT", 200);
    cursor = next;
    found.push(...keys);
  } while (cursor !== "0");
  if (found.length) await redis.del(...found);
});
afterAll(async () => {
  redis?.disconnect();
  await pool.end();
});

describe.skipIf(!reachable)("kunci sesi OLT di Valkey", () => {
  it("dua worker pada OLT yang sama berjalan bergantian, tidak pernah bersamaan; token fencing naik", async () => {
    const a = worker();
    const b = worker();
    let active = 0;
    let maxActive = 0;
    const tokens: number[] = [];
    const task = (label: string) => async (h: { token: number }) => {
      active++;
      maxActive = Math.max(maxActive, active);
      tokens.push(h.token);
      await sleep(60);
      active--;
      return label;
    };
    const results = await Promise.all([a.withLock("olt-1", task("a1")), b.withLock("olt-1", task("b1")), a.withLock("olt-1", task("a2")), b.withLock("olt-1", task("b2"))]);
    expect(results.sort()).toEqual(["a1", "a2", "b1", "b2"]);
    expect(maxActive).toBe(1);
    expect(tokens).toEqual([...tokens].sort((x, y) => x - y));
    expect(new Set(tokens).size).toBe(4);
  });

  it("OLT berbeda tidak saling menunggu", async () => {
    const a = worker();
    const b = worker();
    let both = 0;
    let active = 0;
    const run = (olt: string) =>
      (olt === "olt-1" ? a : b).withLock(olt, async () => {
        active++;
        both = Math.max(both, active);
        await sleep(80);
        active--;
      });
    await Promise.all([run("olt-1"), run("olt-2")]);
    expect(both).toBe(2);
  });

  it("proses kedua gagal jelas (OltBusyError) setelah batas tunggu; pemegang tidak terganggu", async () => {
    const holder = worker();
    const waiter = worker({ waitMs: 150 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;
    const first = holder.withLock("olt-1", async () => {
      entered = true;
      await gate;
      return "selesai";
    });
    while (!entered) await sleep(5);
    const started = Date.now();
    const err = await waiter.withLock("olt-1", async () => "tidak boleh jalan").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OltBusyError);
    expect((err as Error).message).toMatch(/OLT sedang dipakai proses lain.*tidak ada perintah yang dikirim/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    release();
    await expect(first).resolves.toBe("selesai");
  });

  it("kunci dilepas saat tugas gagal (proses 'crash' di dalam aksi): proses lain langsung bisa masuk", async () => {
    const a = worker();
    const b = worker({ waitMs: 500 });
    await expect(a.withLock("olt-1", async () => Promise.reject(new Error("meledak")))).rejects.toThrow("meledak");
    await expect(b.withLock("olt-1", async () => "masuk")).resolves.toBe("masuk");
  });

  it("proses yang mati tanpa melepas kunci: kunci lepas sendiri setelah TTL (tanpa perpanjangan)", async () => {
    // Pemegang "mati": kunci dipasang langsung di Valkey tanpa perpanjangan, TTL pendek
    await redis.set(`${prefix}:olt-lock:olt-1`, "pemilik-mati:1", "PX", 250);
    const b = worker({ waitMs: 2_000 });
    const started = Date.now();
    await expect(b.withLock("olt-1", async (h) => h.token)).resolves.toBeGreaterThan(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  });

  it("perpanjangan menjaga kunci tetap dipegang melebihi TTL", async () => {
    // TTL 1 detik, perpanjangan tiap 50 ms: macet event loop hingga ~900 ms (mesin sibuk) tidak menghilangkan kunci
    const a = worker({ ttlMs: 1_000, renewMs: 50 });
    const b = worker({ ttlMs: 1_000, renewMs: 50, waitMs: 200 });
    let stolen = false;
    await a.withLock("olt-1", async (h) => {
      const intruder = b.withLock("olt-1", async () => (stolen = true)).catch(() => undefined);
      await sleep(2_200); // > 2x TTL
      await h.assertHeld();
      await intruder;
    });
    expect(stolen).toBe(false);
  });

  it("fencing: pemegang yang macet sampai kunci kedaluwarsa dan diambil proses lain berhenti sebelum menulis", async () => {
    // renewMs sangat besar = pemegang macet (tidak sempat memperpanjang)
    const stuck = worker({ ttlMs: 200, renewMs: 60_000 });
    const next = worker({ ttlMs: 5_000, renewMs: 1_000, waitMs: 3_000 });
    let staleToken = 0;
    let freshToken = 0;
    const stuckRun = stuck.withLock("olt-1", async (h) => {
      staleToken = h.token;
      await sleep(500); // melewati TTL
      await h.assertHeld(); // harus gagal: kunci sudah diambil proses lain
      throw new Error("langkah tulis seharusnya tidak tercapai");
    });
    const nextRun = (async () => {
      await sleep(50);
      return next.withLock("olt-1", async (h) => {
        freshToken = h.token;
        await sleep(700);
        await h.assertHeld();
        return "ok";
      });
    })();
    await expect(stuckRun).rejects.toBeInstanceOf(OltLockLostError);
    await expect(nextRun).resolves.toBe("ok");
    expect(freshToken).toBeGreaterThan(staleToken);
    // Kunci milik pemegang baru tidak terhapus oleh pelepasan pemegang lama
  });

  it("pelepasan oleh pemegang lama tidak menghapus kunci pemegang baru", async () => {
    const stuck = worker({ ttlMs: 150, renewMs: 60_000 });
    const next = worker({ ttlMs: 5_000, renewMs: 1_000, waitMs: 3_000 });
    let nextHolds = false;
    const stuckRun = stuck.withLock("olt-1", async () => {
      await sleep(400);
    });
    await sleep(50);
    const nextRun = next.withLock("olt-1", async (h) => {
      await sleep(600);
      await h.assertHeld();
      nextHolds = true;
    });
    await stuckRun; // selesai (dan melepas) saat pemegang baru sedang bekerja
    await nextRun;
    expect(nextHolds).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Dua instance pemroses aksi OLT berbagi OLT yang sama (simulator)
// ---------------------------------------------------------------------------------------------

const KEY = randomBytes(32).toString("base64");
const box = createSecretBox(KEY);
let sim: ZteOltSimulator;
const created = { runs: [] as string[], olts: [] as string[], pons: [] as string[] };

async function setModes() {
  for (const [key, value] of [
    ["zte", { dryRun: false }],
    ["provisioning", { dryRun: false }],
    ["mikrotik", { dryRun: true, defaultRouterId: null }],
  ] as const) {
    await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
  }
}

async function addOlt() {
  const [olt] = await db
    .insert(olts)
    .values({
      name: `OLT-UJI-${randomUUID().slice(0, 8)}`,
      mgmtHost: "127.0.0.1",
      cliProtocol: "telnet",
      cliPort: sim.port,
      cliUsername: sim.username,
      cliPasswordEnc: box.encrypt(sim.password),
      liveMode: true,
    })
    .returning();
  created.olts.push(olt!.id);
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  created.pons.push(pon!.id);
  return olt!;
}

async function addRead(oltId: string, action: "test_connection" | "onu_detail" = "test_connection") {
  const [run] = await db
    .insert(oltActionRuns)
    .values({ action, oltId, params: action === "onu_detail" ? { pon: "1/1/1", onuIndex: 1 } : {}, actorLabel: "Penguji" })
    .returning();
  created.runs.push(run!.id);
  return run!;
}

/** Bungkus kunci supaya tumpang-tindih tugas di KEDUA instance terhitung dalam satu penghitung. */
function counting(inner: OltSessionLock, counter: { active: number; max: number; entered: number }): OltSessionLock {
  return {
    withLock: (oltId, task) =>
      inner.withLock(oltId, async (h) => {
        counter.active++;
        counter.entered++;
        counter.max = Math.max(counter.max, counter.active);
        try {
          return await task(h);
        } finally {
          counter.active--;
        }
      }),
  };
}

describe.skipIf(!reachable)("dua instance pemroses aksi OLT pada OLT yang sama", () => {
  beforeEach(async () => {
    sim = await ZteOltSimulator.start({ onus: [{ pon: "1/1/1", onuIndex: 1, sn: "ZTEG00000001" }] });
    await setModes();
  });
  afterEach(async () => {
    await sim.stop();
    if (created.runs.length) await db.delete(oltActionRuns).where(inArray(oltActionRuns.id, created.runs));
    if (created.olts.length) await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.olts));
    if (created.pons.length) await db.delete(ponPorts).where(inArray(ponPorts.id, created.pons));
    if (created.olts.length) await db.delete(olts).where(inArray(olts.id, created.olts));
    for (const list of Object.values(created)) list.length = 0;
  });
  const processor = (lock: OltSessionLock) =>
    createOltActionProcessor({ db, encryptionKey: KEY, lock, connectTimeoutMs: 1_000, loginTimeoutMs: 2_000, commandTimeoutMs: 2_000 });

  it("aksi bersamaan dari dua worker tidak pernah membuka sesi paralel; keduanya selesai", async () => {
    const olt = await addOlt();
    const counter = { active: 0, max: 0, entered: 0 };
    const p1 = processor(counting(worker(), counter));
    const p2 = processor(counting(worker(), counter));
    const runs = await Promise.all([addRead(olt.id), addRead(olt.id, "onu_detail"), addRead(olt.id), addRead(olt.id, "onu_detail")]);
    const outcomes = await Promise.all(runs.map((r, i) => (i % 2 === 0 ? p1 : p2).process({ runId: r.id })));
    expect(outcomes.map((o) => o.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(counter.entered).toBe(4);
    expect(counter.max).toBe(1);
    expect(sim.connections).toBe(4);
  });

  it("worker kedua gagal jelas bila OLT terus dipegang worker lain; tidak ada sesi yang dibuka", async () => {
    const olt = await addOlt();
    const holder = worker();
    const waiter = processor(worker({ waitMs: 120 }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;
    const held = holder.withLock(olt.id, async () => {
      entered = true;
      await gate;
    });
    while (!entered) await sleep(5);

    // Aksi baca: dicoba ulang lebih dulu (belum percobaan terakhir), lalu gagal dengan pesan jelas
    const read = await addRead(olt.id);
    expect(await waiter.process({ runId: read.id }, { attempt: 1, maxAttempts: 3 })).toMatchObject({ retry: true });
    const final = await waiter.process({ runId: read.id }, { attempt: 3, maxAttempts: 3 });
    expect(final).toMatchObject({ status: "failed", retry: false });
    const [row] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, read.id));
    expect(row!.status).toBe("failed");
    expect(row!.error).toMatch(/OLT sedang dipakai proses lain/);

    // Aksi tulis: tidak pernah dicoba ulang, gagal jelas sebelum ada perintah terkirim
    const [reboot] = await db
      .insert(oltActionRuns)
      .values({
        action: "onu_reboot",
        oltId: olt.id,
        params: { pon: "1/1/1", onuIndex: 1, expectedSn: "ZTEG00000001" },
        secretPayloadEnc: box.encrypt(JSON.stringify({ commands: ["pon-onu-mng gpon-onu_1/1/1:1", "reboot"], secrets: [] })),
        actorLabel: "Penguji",
      })
      .returning();
    created.runs.push(reboot!.id);
    expect(await waiter.process({ runId: reboot!.id }, { attempt: 1, maxAttempts: 3 })).toMatchObject({ status: "failed", retry: false });
    const [rebootRow] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, reboot!.id));
    expect(rebootRow!.status).toBe("failed");
    expect(rebootRow!.error).toMatch(/OLT sedang dipakai proses lain/);

    expect(sim.connections).toBe(0);
    expect(sim.commandLog).toEqual([]);
    release();
    await held;
  });

  it("kunci dalam satu proses (tanpa Valkey) tetap menjalankan aksi untuk OLT yang sama berurutan", async () => {
    const olt = await addOlt();
    const counter = { active: 0, max: 0, entered: 0 };
    const p = processor(counting(createMemoryOltLock(), counter));
    const runs = await Promise.all([addRead(olt.id), addRead(olt.id)]);
    await Promise.all(runs.map((r) => p.process({ runId: r.id })));
    expect(counter.max).toBe(1);
  });
});
