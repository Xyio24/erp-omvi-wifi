/**
 * Handler traffic live on-demand (apps/poller/src/live.ts) dengan jam & pembaca router palsu,
 * serta readRouterUser terhadap simulator RouterOS di 127.0.0.1. Tidak ada perangkat sungguhan.
 */
import { nocKeys, parseLiveTrafficSample, type LiveTrafficSample } from "@omvi/core";
import { createDb } from "@omvi/db";
import { RouterOsSimulator, SIMULATOR_DEFAULT_USER } from "@omvi/mikrotik/testing";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceInventory, RouterTarget } from "../src/devices";
import { attachLiveTrafficHandler, LiveTrafficHandler, LIVE_MIN_GAP_MS, type LiveBusClient } from "../src/live";
import { createLogger, SecretRedactor } from "../src/log";
import { readRouterUser, type RouterUserReader, type RouterUserReading } from "../src/router";
import { cleanup, makeRouter, makeSubscription } from "./fixtures";
import { DEFAULT_NOC_SETTINGS, type NocSettings } from "@omvi/core";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-poller-live-test" });
// Valkey dipakai bersama proses lain: prefix unik per proses tes
const PREFIX = `noc_livetest_${randomUUID().slice(0, 8)}`;
const keys = nocKeys(PREFIX);

class Clock {
  t = Date.parse("2026-12-14T03:00:00Z");
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

const target = (id: string): RouterTarget => ({
  kind: "router",
  id,
  name: `R-${id}`,
  connection: { host: "127.0.0.1", port: 1, tls: false, username: "u", password: "p" },
});
const inventory = (...ids: string[]): DeviceInventory => ({ olts: [], routers: ids.map(target), problems: [] });

let clock: Clock;
let published: Array<{ channel: string; sample: LiveTrafficSample }>;
let settings: NocSettings;

function makeHandler(over: { readUser: RouterUserReader; routers?: string[]; maxConcurrent?: number }) {
  const log = createLogger({ redactor: new SecretRedactor(), level: "debug", write: () => {} });
  return new LiveTrafficHandler({
    db,
    redactor: new SecretRedactor(),
    log,
    keyPrefix: PREFIX,
    getSettings: async () => settings,
    getInventory: async () => inventory(...(over.routers ?? ["r1"])),
    readUser: over.readUser,
    publish: async (channel, message) => {
      published.push({ channel, sample: parseLiveTrafficSample(message)! });
    },
    now: clock.now,
    ...(over.maxConcurrent ? { maxConcurrent: over.maxConcurrent } : {}),
  });
}

const reading = (at: number, rx: number, tx: number, sessionId = "*1"): RouterUserReading => ({
  at,
  sessionId,
  address: "192.0.2.50",
  counter: { rxBytes: rx, txBytes: tx },
});

beforeEach(async () => {
  await cleanup(db);
  clock = new Clock();
  published = [];
  settings = { ...DEFAULT_NOC_SETTINGS, enabled: true };
});
afterEach(async () => {
  await cleanup(db);
});
afterAll(async () => {
  await pool.end();
});

const request = (id: string) => JSON.stringify({ subscriptionId: id });

describe("LiveTrafficHandler", () => {
  it("nonaktif: tidak membaca router dan tidak menjawab", async () => {
    settings = { ...DEFAULT_NOC_SETTINGS, enabled: false };
    const sub = await makeSubscription(db, { pppoe: "live-a" });
    const readUser = vi.fn<RouterUserReader>();
    expect(await makeHandler({ readUser }).handle(request(sub.id))).toBe("disabled");
    expect(readUser).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it("pesan sampah, id bukan UUID, layanan tidak ada atau sudah berhenti diabaikan", async () => {
    const ended = await makeSubscription(db, { pppoe: "live-ended", status: "terminated" });
    const readUser = vi.fn<RouterUserReader>();
    const h = makeHandler({ readUser });
    expect(await h.handle("bukan json")).toBe("ignored");
    expect(await h.handle(JSON.stringify({ subscriptionId: "x" }))).toBe("ignored");
    expect(await h.handle(request("11111111-1111-4111-8111-111111111111"))).toBe("unknown_subscription");
    clock.advance(5000);
    expect(await h.handle(request(ended.id))).toBe("unknown_subscription");
    expect(readUser).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it("bacaan pertama tanpa bps, kedua menghitung bps (download = tx router) dan dijawab di channel layanan", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-b" });
    const t0 = clock.now();
    const readings = [reading(t0, 0, 0), reading(t0 + 3000, 375_000, 3_750_000)];
    const readUser = vi.fn<RouterUserReader>(async (_t, username) => {
      expect(username).toBe("live-b");
      return readings.shift()!;
    });
    const h = makeHandler({ readUser });

    expect(await h.handle(request(sub.id))).toBe("published");
    expect(published[0]!.channel).toBe(keys.liveSample(sub.id));
    expect(published[0]!.sample).toMatchObject({ subscriptionId: sub.id, online: true, rxBps: null, txBps: null, ipAddress: "192.0.2.50" });

    clock.advance(3000);
    expect(await h.handle(request(sub.id))).toBe("published");
    // router tx +3,75 MB / 3 dtk = 10 Mbps ke pelanggan (download); rx +375 KB = 1 Mbps dari pelanggan (upload)
    expect(published[1]!.sample).toMatchObject({ rxBps: 10_000_000, txBps: 1_000_000, online: true });
  });

  it("permintaan beruntun dalam selang minimum digabung (hanya satu pembacaan router)", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-c" });
    const readUser = vi.fn<RouterUserReader>(async () => reading(clock.now(), 0, 0));
    const h = makeHandler({ readUser });
    expect(await h.handle(request(sub.id))).toBe("published");
    clock.advance(LIVE_MIN_GAP_MS - 1);
    expect(await h.handle(request(sub.id))).toBe("throttled");
    expect(readUser).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(await h.handle(request(sub.id))).toBe("published");
    expect(readUser).toHaveBeenCalledTimes(2);
  });

  it("permintaan bersamaan untuk layanan yang sama hanya membaca sekali; melebihi batas bersamaan dibuang", async () => {
    const a = await makeSubscription(db, { pppoe: "live-d1" });
    const b = await makeSubscription(db, { pppoe: "live-d2" });
    const c = await makeSubscription(db, { pppoe: "live-d3" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const readUser = vi.fn<RouterUserReader>(async () => {
      await gate;
      return reading(clock.now(), 0, 0);
    });
    const h = makeHandler({ readUser, maxConcurrent: 2 });
    const first = h.handle(request(a.id));
    const dup = h.handle(request(a.id));
    const second = h.handle(request(b.id));
    const third = h.handle(request(c.id));
    expect(await dup).toBe("throttled");
    expect(await third).toBe("busy");
    release();
    expect(await first).toBe("published");
    expect(await second).toBe("published");
    expect(readUser).toHaveBeenCalledTimes(2);
  });

  it("sesi berganti atau counter turun: bps null (bukan negatif)", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-e" });
    const t0 = clock.now();
    const readings = [reading(t0, 1000, 1000, "*1"), reading(t0 + 3000, 2000, 2000, "*2"), reading(t0 + 6000, 10, 10, "*2")];
    const h = makeHandler({ readUser: async () => readings.shift()! });
    for (let i = 0; i < 3; i++) {
      await h.handle(request(sub.id));
      clock.advance(3000);
    }
    expect(published.map((p) => [p.sample.rxBps, p.sample.txBps])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
  });

  it("bacaan counter lama (> 30 detik) tidak dipakai menghitung laju", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-f" });
    const t0 = clock.now();
    const readings = [reading(t0, 0, 0), reading(t0 + 60_000, 9_999_999, 9_999_999)];
    const h = makeHandler({ readUser: async () => readings.shift()! });
    await h.handle(request(sub.id));
    clock.advance(60_000);
    await h.handle(request(sub.id));
    expect(published[1]!.sample.rxBps).toBeNull();
  });

  it("pelanggan tidak online di semua router: online=false; sampel kosong", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-g" });
    const readUser = vi.fn<RouterUserReader>(async () => null);
    const h = makeHandler({ readUser, routers: ["r1", "r2"] });
    expect(await h.handle(request(sub.id))).toBe("published");
    expect(readUser).toHaveBeenCalledTimes(2);
    expect(published[0]!.sample).toMatchObject({ online: false, rxBps: null, txBps: null, ipAddress: null });
  });

  it("router pertama gagal: coba router kedua; router gagal dikenai backoff", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-h" });
    const calls: string[] = [];
    const readUser: RouterUserReader = async (t) => {
      calls.push(t.id);
      if (t.id === "r1") throw new Error("koneksi ditolak");
      return reading(clock.now(), 0, 0);
    };
    const h = makeHandler({ readUser, routers: ["r1", "r2"] });
    expect(await h.handle(request(sub.id))).toBe("published");
    expect(calls).toEqual(["r1", "r2"]);
    clock.advance(LIVE_MIN_GAP_MS);
    await h.handle(request(sub.id));
    // r1 masih dalam backoff (30 detik): tidak dicoba lagi
    expect(calls).toEqual(["r1", "r2", "r2"]);
  });

  it("semua router gagal: tidak menjawab (API jatuh kembali ke sampel tersimpan)", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-i" });
    const h = makeHandler({
      readUser: async () => {
        throw new Error("timeout");
      },
    });
    expect(await h.handle(request(sub.id))).toBe("router_failed");
    expect(published).toEqual([]);
  });

  it("tidak ada router terdaftar: tidak menjawab", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-j" });
    const readUser = vi.fn<RouterUserReader>();
    expect(await makeHandler({ readUser, routers: [] }).handle(request(sub.id))).toBe("router_failed");
    expect(readUser).not.toHaveBeenCalled();
  });
});

describe("attachLiveTrafficHandler", () => {
  it("hanya memproses pesan di channel permintaan", async () => {
    const sub = await makeSubscription(db, { pppoe: "live-k" });
    let listener: ((channel: string, message: string) => void) | undefined;
    const subscribed: string[] = [];
    const client: LiveBusClient = {
      subscribe: async (c) => void subscribed.push(c),
      unsubscribe: async () => {},
      on: (_e, l) => void (listener = l),
    };
    const readUser = vi.fn<RouterUserReader>(async () => reading(clock.now(), 0, 0));
    const log = createLogger({ redactor: new SecretRedactor(), level: "debug", write: () => {} });
    const stop = await attachLiveTrafficHandler(makeHandler({ readUser }), client, log);
    expect(subscribed).toEqual([keys.liveRequest]);
    listener!("channel-lain", request(sub.id));
    await new Promise((r) => setTimeout(r, 50));
    expect(readUser).not.toHaveBeenCalled();
    listener!(keys.liveRequest, request(sub.id));
    await vi.waitFor(() => expect(published).toHaveLength(1));
    await stop();
  });
});

describe("readRouterUser (simulator RouterOS)", () => {
  let sim: RouterOsSimulator;
  beforeEach(async () => {
    sim = await RouterOsSimulator.start();
  });
  afterEach(async () => {
    await sim.close();
  });

  it("membaca sesi dan counter hanya untuk satu pengguna; pengguna offline = null", async () => {
    const router = await makeRouter(db, { port: sim.port, username: SIMULATOR_DEFAULT_USER.name, password: SIMULATOR_DEFAULT_USER.password });
    void router;
    for (const name of ["uji-x", "uji-y"]) sim.addSecret({ name, password: "rahasia-ppp" });
    sim.connectSession("uji-x", { address: "192.0.2.31" });
    sim.connectSession("uji-y", { address: "192.0.2.32" });
    sim.updateInterface("<pppoe-uji-x>", { "rx-byte": "1000", "tx-byte": "2000" });
    const t: RouterTarget = { kind: "router", id: "x", name: "x", connection: sim.clientOptions() };
    const opts = { connectTimeoutMs: 2000, commandTimeoutMs: 2000 };

    const x = await readRouterUser(t, "uji-x", opts);
    expect(x).toMatchObject({ address: "192.0.2.31", counter: { rxBytes: 1000, txBytes: 2000 } });
    expect(await readRouterUser(t, "uji-tidak-ada", opts)).toBeNull();
    // Hanya perintah print: tidak ada perintah tulis
    const writes = sim.commands().filter((c) => /\/(add|set|remove|disable|enable)$/.test(c[0] ?? ""));
    expect(writes).toEqual([]);
  });
});
