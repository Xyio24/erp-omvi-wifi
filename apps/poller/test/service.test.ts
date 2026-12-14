/**
 * Layanan poller berkala dengan jam palsu: simulator RouterOS & agent SNMP lokal di 127.0.0.1.
 * Menguji: pengaturan nonaktif (tidak ada perangkat dihubungi), bps dari selisih counter,
 * counter reset, sesi baru, layanan offline, status & kesehatan perangkat, backoff perangkat
 * yang tidak terjangkau, dan mode poll sekali (dry vs --write).
 */
import { createDb, desc, eq } from "@omvi/db";
import { onuStateSamples, trafficSamples } from "@omvi/db/schema";
import { MikrotikApi, RouterOsClient } from "@omvi/mikrotik";
import { RouterOsSimulator, SIMULATOR_DEFAULT_USER } from "@omvi/mikrotik/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, SecretRedactor, type Logger } from "../src/log";
import { pollOnce } from "../src/once";
import { readRouter } from "../src/router";
import { PollerService, type PollerServiceOptions } from "../src/service";
import { createNetSnmpClient } from "../src/snmp/session";
import { MemoryNocStore } from "../src/store";
import { cleanup, makeOlt, makeRouter, makeSubscription, setNocSettings, testBox } from "./fixtures";
import { startTestSnmpAgent, TEST_COMMUNITY, type TestSnmpAgent } from "./snmp-agent";

const { db, pool } = createDb({ max: 4, applicationName: "omvi-poller-test" });

class Clock {
  t = Date.parse("2026-12-14T03:00:00Z");
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

function captureLog(redactor: SecretRedactor): { log: Logger; lines: () => Array<Record<string, unknown>> } {
  const out: string[] = [];
  return { log: createLogger({ redactor, level: "debug", write: (line) => out.push(line) }), lines: () => out.map((l) => JSON.parse(l)) };
}

let sim: RouterOsSimulator;
let agent: TestSnmpAgent;
let clock: Clock;
let store: MemoryNocStore;
let redactor: SecretRedactor;
let service: PollerService | undefined;

function makeService(overrides: Partial<PollerServiceOptions> = {}) {
  redactor = new SecretRedactor();
  const captured = captureLog(redactor);
  service = new PollerService({ db, box: testBox, store, log: captured.log, redactor, now: clock.now, tickMs: 1000, ...overrides });
  return { service, logs: captured.lines };
}

async function runTick(s: PollerService) {
  const summary = await s.tick();
  await s.idle();
  return summary;
}

async function traffic(subscriptionId: string) {
  return db.select().from(trafficSamples).where(eq(trafficSamples.subscriptionId, subscriptionId)).orderBy(desc(trafficSamples.time));
}

beforeAll(async () => {
  agent = await startTestSnmpAgent([{ pon: { shelf: 1, slot: 1, port: 1 }, onu: 1, phase: 4, onuRx: 5000, oltRx: -21549 }]);
});

beforeEach(async () => {
  await cleanup(db);
  clock = new Clock();
  store = new MemoryNocStore();
  sim = await RouterOsSimulator.start();
});

afterEach(async () => {
  await service?.stop(5000);
  service = undefined;
  await sim.close();
  await cleanup(db);
});

afterAll(async () => {
  await agent.close();
  await pool.end();
});

describe("pengaturan nonaktif", () => {
  it("tidak ada perangkat yang dihubungi; log 'nonaktif' sekali; heartbeat tetap ditulis", async () => {
    await setNocSettings(db, { enabled: false });
    await makeOlt(db, { host: `127.0.0.1:${agent.port}`, community: TEST_COMMUNITY, ports: [[1, 1, 1]] });
    await makeRouter(db, { port: sim.port, username: SIMULATOR_DEFAULT_USER.name, password: SIMULATOR_DEFAULT_USER.password });
    const snmpFactory = vi.fn(createNetSnmpClient);
    const routerReader = vi.fn(readRouter);
    const { service: s, logs } = makeService({ snmpFactory, routerReader });

    for (let i = 0; i < 3; i++) {
      expect(await runTick(s)).toEqual({ enabled: false, launchedOlts: [], trafficLaunched: false });
      clock.advance(60_000);
    }
    expect(snmpFactory).not.toHaveBeenCalled();
    expect(routerReader).not.toHaveBeenCalled();
    expect(sim.connectionCount).toBe(0);
    expect(store.status.size).toBe(0);
    expect(store.lastHeartbeat).toMatchObject({ enabled: false });
    expect(logs().filter((l) => String(l.msg).includes("nonaktif"))).toHaveLength(1);
    expect(await db.select().from(onuStateSamples)).toEqual([]);
  });

  it("pengaturan belum ada di database = nonaktif", async () => {
    const routerReader = vi.fn(readRouter);
    await makeRouter(db, { port: sim.port, username: SIMULATOR_DEFAULT_USER.name, password: SIMULATOR_DEFAULT_USER.password });
    const { service: s } = makeService({ routerReader });
    expect((await runTick(s)).enabled).toBe(false);
    expect(routerReader).not.toHaveBeenCalled();
  });
});

describe("traffic MikroTik", () => {
  it("online/offline, bps dari selisih counter, counter reset, sesi baru; status & kesehatan router", async () => {
    await setNocSettings(db, { enabled: true, trafficIntervalSec: 300 });
    const router = await makeRouter(db, { port: sim.port, username: SIMULATOR_DEFAULT_USER.name, password: SIMULATOR_DEFAULT_USER.password });
    const a = await makeSubscription(db, { pppoe: "uji-a" });
    const b = await makeSubscription(db, { pppoe: "uji-b", status: "isolated" });
    const c = await makeSubscription(db, { pppoe: "uji-c" });
    const pending = await makeSubscription(db, { pppoe: "uji-d", status: "pending_install" });
    for (const name of ["uji-a", "uji-b", "uji-c", "uji-asing"]) sim.addSecret({ name, password: "rahasia-ppp" });
    sim.connectSession("uji-a", { address: "192.0.2.21" });
    sim.connectSession("uji-b", { address: "192.0.2.22" });
    sim.connectSession("uji-asing");
    const { service: s, logs } = makeService();

    // Siklus 1: belum ada patokan counter -> bps null
    expect((await runTick(s)).trafficLaunched).toBe(true);
    expect((await traffic(a.id))[0]).toMatchObject({ online: true, ipAddress: "192.0.2.21", rxBps: null, txBps: null });
    expect((await traffic(b.id))[0]).toMatchObject({ online: true, ipAddress: "192.0.2.22" });
    expect((await traffic(c.id))[0]).toMatchObject({ online: false, ipAddress: null, rxBps: null, txBps: null });
    expect(await traffic(pending.id)).toEqual([]);
    expect(store.status.get(`router:${router.id}`)).toMatchObject({ status: "ok", message: "3 sesi PPPoE online", failures: 0 });
    expect(store.health.get(`router:${router.id}`)).toMatchObject({ version: "7.16.2 (stable)", cpuLoad: 3, uptimeSeconds: 788_645 });
    expect(logs().some((l) => l.msg === "Sesi PPPoE tanpa layanan terdeteksi" && l.count === 1)).toBe(true);
    expect(store.counters.get(router.id)?.get("uji-a")).toMatchObject({ rxBytes: 0, txBytes: 0 });

    // Belum jatuh tempo: tidak ada siklus baru
    clock.advance(60_000);
    expect((await runTick(s)).trafficLaunched).toBe(false);

    // Siklus 2 (300 detik setelah siklus 1): router tx +37,5 MB (download 1 Mbps), rx +3,75 MB (upload 100 kbps)
    sim.updateInterface("<pppoe-uji-a>", { "rx-byte": "3750000", "tx-byte": "37500000" });
    sim.connectSession("uji-c", { address: "192.0.2.23" });
    clock.advance(240_000);
    expect((await runTick(s)).trafficLaunched).toBe(true);
    expect((await traffic(a.id))[0]).toMatchObject({ online: true, rxBps: 1_000_000, txBps: 100_000 });
    expect((await traffic(b.id))[0]).toMatchObject({ online: true, rxBps: 0, txBps: 0 });
    // Sesi baru: patokan baru, bps null
    expect((await traffic(c.id))[0]).toMatchObject({ online: true, ipAddress: "192.0.2.23", rxBps: null });

    // Siklus 3: counter turun (router reboot/reset) -> bps null, lalu normal lagi di siklus 4
    sim.updateInterface("<pppoe-uji-a>", { "rx-byte": "1000", "tx-byte": "2000" });
    clock.advance(300_000);
    await runTick(s);
    expect((await traffic(a.id))[0]).toMatchObject({ online: true, rxBps: null, txBps: null });
    sim.updateInterface("<pppoe-uji-a>", { "rx-byte": "76000", "tx-byte": "752000" });
    clock.advance(300_000);
    await runTick(s);
    expect((await traffic(a.id))[0]).toMatchObject({ online: true, rxBps: 20_000, txBps: 2_000 });

    // Sesi diputus (dial ulang) -> sesi baru dengan counter dari nol: bps null, bukan negatif
    const client = await RouterOsClient.connect(sim.clientOptions());
    try {
      await new MikrotikApi(client).pppActive.removeByName("uji-a");
    } finally {
      await client.close();
    }
    clock.advance(300_000);
    await runTick(s);
    expect((await traffic(a.id))[0]).toMatchObject({ online: false, rxBps: null });
    sim.connectSession("uji-a");
    clock.advance(300_000);
    await runTick(s);
    expect((await traffic(a.id))[0]).toMatchObject({ online: true, rxBps: null, txBps: null });

    // Semua perintah ke router hanya baca (print)
    const paths = sim.received.map((r) => r.words[0]).filter((p) => p !== "/login" && p !== "/quit");
    expect(new Set(paths)).toEqual(new Set(["/system/resource/print", "/ppp/active/print", "/interface/print", "/ppp/active/remove"]));
    expect(sim.received.filter((r) => r.words[0] === "/ppp/active/remove")).toHaveLength(1); // dari tes, bukan poller
  });

  it("router tidak terjangkau: status error tanpa rahasia, backoff, layanan tidak dicatat offline", async () => {
    await setNocSettings(db, { enabled: true, trafficIntervalSec: 60 });
    const port = sim.port;
    await sim.close();
    const router = await makeRouter(db, { port, username: "api-uji", password: "password-router-rahasia" });
    const c = await makeSubscription(db, { pppoe: "uji-c" });
    const routerReader = vi.fn(readRouter);
    const { service: s, logs } = makeService({ routerReader, routerConnectTimeoutMs: 1000 });

    await runTick(s);
    const status = store.status.get(`router:${router.id}`)!;
    expect(status).toMatchObject({ status: "error", failures: 1, lastOkAt: null });
    expect(new Date(status.retryAt!).getTime()).toBe(clock.t + 30_000);
    expect(await traffic(c.id)).toEqual([]);
    expect(JSON.stringify([...store.status.values(), ...logs()])).not.toContain("password-router-rahasia");

    // Jatuh tempo lagi (60 dtk) dan backoff (30 dtk) sudah lewat -> dicoba, gagal kedua: backoff 60 dtk
    clock.advance(60_000);
    await runTick(s);
    expect(routerReader).toHaveBeenCalledTimes(2);
    expect(store.status.get(`router:${router.id}`)).toMatchObject({ failures: 2 });

    // Siklus berikutnya jatuh tempo tetapi router masih backoff -> tidak dihubungi
    clock.advance(59_000);
    await runTick(s);
    expect(routerReader).toHaveBeenCalledTimes(2);
  });
});

describe("OLT berkala", () => {
  it("status ONU tiap interval status, redaman tiap interval redaman; kesehatan OLT tersimpan", async () => {
    await setNocSettings(db, { enabled: true, onuStateIntervalSec: 60, opticalIntervalSec: 300 });
    const { olt, port } = await makeOlt(db, { host: `127.0.0.1:${agent.port}`, community: TEST_COMMUNITY, ports: [[1, 1, 1]] });
    const sub = await makeSubscription(db, { ponPortId: port("1/1/1"), onuIndex: 1 });
    const { service: s, logs } = makeService();

    expect((await runTick(s)).launchedOlts).toEqual([olt.name]);
    expect(store.status.get(`olt:${olt.id}`)).toMatchObject({ status: "ok" });
    expect(store.status.get(`olt:${olt.id}`)!.message).toContain("1 ONU terpetakan");
    expect(store.status.get(`olt:${olt.id}`)!.message).toContain("OID belum terverifikasi");
    expect(store.health.get(`olt:${olt.id}`)).toMatchObject({ description: "ZXA10 C320 (simulator uji)" });
    expect(logs().filter((l) => String(l.msg).includes("belum terverifikasi"))).toHaveLength(1);

    clock.advance(60_000);
    await runTick(s);
    clock.advance(60_000);
    await runTick(s);
    const states = await db.select().from(onuStateSamples).where(eq(onuStateSamples.subscriptionId, sub.id));
    expect(states.map((r) => r.state)).toEqual(["working", "working", "working"]);
    const { onuOptical } = await import("@omvi/db/schema");
    expect(await db.select().from(onuOptical)).toHaveLength(1);
    // Peringatan "belum terverifikasi" tetap hanya sekali
    expect(logs().filter((l) => String(l.msg).includes("belum terverifikasi"))).toHaveLength(1);
  });

  it("OLT tidak terjangkau: backoff eksponensial, tidak dicoba selama backoff", async () => {
    await setNocSettings(db, { enabled: true, onuStateIntervalSec: 30, snmpTimeoutMs: 500 });
    const { olt } = await makeOlt(db, { host: `127.0.0.1:${agent.port}`, community: "komunitas-salah", ports: [[1, 1, 1]] });
    const snmpFactory = vi.fn(createNetSnmpClient);
    const { service: s, logs } = makeService({ snmpFactory });

    await runTick(s);
    expect(store.status.get(`olt:${olt.id}`)).toMatchObject({ status: "error", failures: 1 });
    expect(store.status.get(`olt:${olt.id}`)!.message).toMatch(/timeout/);
    clock.advance(31_000);
    await runTick(s);
    expect(store.status.get(`olt:${olt.id}`)).toMatchObject({ failures: 2 });
    // Backoff kedua 60 dtk: jatuh tempo status (30 dtk) lewat tetapi OLT tidak dihubungi
    clock.advance(31_000);
    expect((await runTick(s)).launchedOlts).toEqual([]);
    expect(snmpFactory).toHaveBeenCalledTimes(2);
    expect(JSON.stringify([...store.status.values(), ...logs()])).not.toContain("komunitas-salah");
  });

  it("batas perangkat bersamaan dipatuhi", async () => {
    await setNocSettings(db, { enabled: true, maxConcurrentDevices: 1 });
    for (let i = 0; i < 3; i++) await makeOlt(db, { host: `127.0.0.1:${agent.port}`, community: TEST_COMMUNITY, ports: [[1, 1, 1]] });
    let active = 0;
    let peak = 0;
    const snmpFactory: typeof createNetSnmpClient = (o) => {
      const inner = createNetSnmpClient(o);
      return {
        ...inner,
        async get(oids) {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 50));
          active--;
          return inner.get(oids);
        },
      };
    };
    const { service: s } = makeService({ snmpFactory });
    expect((await runTick(s)).launchedOlts).toHaveLength(3);
    expect(peak).toBe(1);
  });
});

describe("poll sekali (diagnosa)", () => {
  it("dry: membaca perangkat terdaftar tanpa menyimpan; --write menyimpan", async () => {
    await setNocSettings(db, { enabled: false });
    const { olt, port } = await makeOlt(db, { host: `127.0.0.1:${agent.port}`, community: TEST_COMMUNITY, ports: [[1, 1, 1]] });
    await makeSubscription(db, { ponPortId: port("1/1/1"), onuIndex: 1 });
    const router = await makeRouter(db, { port: sim.port, username: SIMULATOR_DEFAULT_USER.name, password: SIMULATOR_DEFAULT_USER.password });
    sim.addSecret({ name: "uji-a" });
    sim.connectSession("uji-a");
    await makeSubscription(db, { pppoe: "uji-a" });
    const lines: string[] = [];
    const red = new SecretRedactor();
    const base = { db, box: testBox, redactor: red, ctx: { snmpFactory: createNetSnmpClient, routerReader: readRouter }, store, print: (l: string) => lines.push(l) };

    const dry = await pollOnce({ ...base, write: false });
    expect(dry).toEqual({ ok: true, olts: 1, routers: 1, failures: 0 });
    expect(lines.join("\n")).toContain("Mode: dry");
    expect(lines.join("\n")).toContain("NONAKTIF");
    expect(lines.join("\n")).toContain("terpetakan 1");
    expect(lines.join("\n")).toContain("online 1");
    expect(await db.select().from(onuStateSamples)).toEqual([]);
    expect(await db.select().from(trafficSamples)).toEqual([]);
    expect(store.status.size).toBe(0);
    expect(lines.join("\n")).not.toContain(TEST_COMMUNITY);
    expect(lines.join("\n")).not.toContain(SIMULATOR_DEFAULT_USER.password);

    const written = await pollOnce({ ...base, write: true, oltFilter: olt.name });
    expect(written).toMatchObject({ ok: true, olts: 1, routers: 0 });
    expect(await db.select().from(onuStateSamples)).toHaveLength(1);
    expect(store.status.get(`olt:${olt.id}`)).toMatchObject({ status: "ok" });
    expect(store.status.has(`router:${router.id}`)).toBe(false);

    expect(await pollOnce({ ...base, write: false, oltFilter: "OLT-TIDAK-ADA" })).toMatchObject({ ok: false, olts: 0 });
  });
});
