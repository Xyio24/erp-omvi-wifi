/**
 * Pengumpul SNMP OLT terhadap agent SNMP lokal (net-snmp, 127.0.0.1 port acak) yang melayani
 * OID fixture tabel ZTE. Tidak ada host lain yang dihubungi.
 */
import { createDb, eq } from "@omvi/db";
import { olts, onuOptical, onuStateSamples } from "@omvi/db/schema";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadDevices, parseHostPort } from "../src/devices";
import { runOltJob } from "../src/jobs";
import { SecretRedactor } from "../src/log";
import { loadOnuMapping } from "../src/repo";
import { readRouter } from "../src/router";
import { pollOlt } from "../src/snmp/olt";
import { createNetSnmpClient } from "../src/snmp/session";
import { cleanup, makeOlt, makeSubscription, testBox } from "./fixtures";
import { startTestSnmpAgent, TEST_COMMUNITY, type TestSnmpAgent } from "./snmp-agent";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-poller-test" });
let agent: TestSnmpAgent;

beforeAll(async () => {
  await cleanup(db);
  agent = await startTestSnmpAgent(
    [
      // PON 1/1/1: ONU 1 working + daya optik, ONU 2 LOS tanpa daya, ONU 3 tanpa layanan aktif
      { pon: { shelf: 1, slot: 1, port: 1 }, onu: 1, phase: 4, onuRx: 5000, oltRx: -21549, onuTx: 16000 },
      { pon: { shelf: 1, slot: 1, port: 1 }, onu: 2, phase: 2, onuRx: 65535, oltRx: -80000, onuTx: 65535 },
      { pon: { shelf: 1, slot: 1, port: 1 }, onu: 3, phase: 7 },
      // PON 1/1/2: ONU 1 dying gasp, Rx ONU saja
      { pon: { shelf: 1, slot: 1, port: 2 }, onu: 1, phase: 5, onuRx: 4396 },
      // PON 1/2/1 tidak terdaftar di database: tidak pernah di-walk
      { pon: { shelf: 1, slot: 2, port: 1 }, onu: 9, phase: 4 },
    ],
    { sysDescr: "ZXA10 C320 uji", uptimeTicks: 8_640_000 },
  );
});

afterEach(() => cleanup(db));

afterAll(async () => {
  await agent.close();
  await pool.end();
});

async function fixture() {
  const { olt, port } = await makeOlt(db, {
    host: `127.0.0.1:${agent.port}`,
    community: TEST_COMMUNITY,
    ports: [
      [1, 1, 1],
      [1, 1, 2],
    ],
  });
  const a = await makeSubscription(db, { ponPortId: port("1/1/1"), onuIndex: 1 });
  const b = await makeSubscription(db, { ponPortId: port("1/1/1"), onuIndex: 2 });
  // Layanan berhenti di slot ONU 3: tidak dipetakan (ONU 3 = tanpa layanan)
  await makeSubscription(db, { ponPortId: port("1/1/1"), onuIndex: 3, status: "terminated" });
  const c = await makeSubscription(db, { ponPortId: port("1/1/2"), onuIndex: 1, status: "isolated" });
  // ONU 7 tidak ada di OLT -> "layanan tidak terlihat"
  await makeSubscription(db, { ponPortId: port("1/1/2"), onuIndex: 7 });
  const redactor = new SecretRedactor();
  const inventory = await loadDevices(db, testBox, redactor);
  const target = inventory.olts.find((o) => o.id === olt.id)!;
  return { olt, target, a, b, c, redactor };
}

describe("alamat perangkat", () => {
  it("host, host:port, [ipv6]:port; menolak format aneh", () => {
    expect(parseHostPort("192.0.2.10", 161)).toEqual({ host: "192.0.2.10", port: 161 });
    expect(parseHostPort("127.0.0.1:1161", 161)).toEqual({ host: "127.0.0.1", port: 1161 });
    expect(parseHostPort("[::1]:1161", 161)).toEqual({ host: "::1", port: 1161 });
    expect(parseHostPort("[::1]", 161)).toEqual({ host: "::1", port: 161 });
    expect(parseHostPort("::1", 161)).toBeNull();
    expect(parseHostPort("192.0.2.10:99999", 161)).toBeNull();
    expect(parseHostPort("http://192.0.2.10", 161)).toBeNull();
    expect(parseHostPort("a b", 161)).toBeNull();
    expect(parseHostPort("", 161)).toBeNull();
  });
});

describe("daftar perangkat", () => {
  it("OLT tanpa community dilewati diam-diam, SNMP v3 & community rusak dilaporkan, community didaftarkan ke redactor", async () => {
    const { target, redactor } = await fixture();
    expect(target).toMatchObject({ host: "127.0.0.1", port: agent.port, community: TEST_COMMUNITY });
    expect(target.ponPorts.map((p) => `${p.shelf}/${p.slot}/${p.port}`)).toEqual(["1/1/1", "1/1/2"]);
    expect(redactor.redact(`community ${TEST_COMMUNITY}!`)).toBe("community ***!");

    const v3 = await makeOlt(db, { host: "192.0.2.1", community: "komunitas-v3", ports: [] });
    await db.update(olts).set({ snmpVersion: "3" }).where(eq(olts.id, v3.olt.id));
    await db.insert(olts).values({ name: "OLT-TANPA-SNMP", mgmtHost: "192.0.2.2" });
    await db.insert(olts).values({ name: "OLT-KUNCI-LAIN", mgmtHost: "192.0.2.3", snmpCommunityEnc: "v1:rusak:rusak:rusak" });
    const inv = await loadDevices(db, testBox, new SecretRedactor());
    expect(inv.olts.map((o) => o.id)).toEqual([target.id]);
    expect(inv.problems.map((p) => p.message).sort()).toEqual([
      "SNMP community tidak bisa dibuka (kunci enkripsi berbeda?)",
      "SNMP v3 belum didukung poller; gunakan v2c",
    ]);
  });
});

describe("pengumpul SNMP OLT", () => {
  it("status & redaman per ONU dipetakan ke layanan; ONU tanpa layanan dihitung", async () => {
    const { target, a, b, c } = await fixture();
    const client = createNetSnmpClient({ host: target.host, port: target.port, community: target.community, timeoutMs: 2000 });
    const now = new Date("2026-12-14T03:00:00Z");
    try {
      const mapping = await loadOnuMapping(db, target.ponPorts);
      expect(mapping.size).toBe(4);
      const r = await pollOlt(client, target, mapping, { state: true, optical: true }, agent.profile, now);

      expect(r.health).toMatchObject({ description: "ZXA10 C320 uji", uptimeSeconds: 86_400, at: now.toISOString() });
      const states = Object.fromEntries(r.stateRows.map((row) => [row.subscriptionId, row.state]));
      expect(states).toEqual({ [a.id]: "working", [b.id]: "los", [c.id]: "dying_gasp" });
      expect(r.stateRows.every((row) => row.time.getTime() === now.getTime())).toBe(true);

      // ONU 2 offline (semua daya tidak valid) tidak menghasilkan baris redaman
      expect(r.opticalRows).toEqual([
        { time: now, subscriptionId: a.id, onuRxDbm: -20, oltRxDbm: -21.549, onuTxDbm: 2 },
        { time: now, subscriptionId: c.id, onuRxDbm: -21.208, oltRxDbm: null, onuTxDbm: null },
      ]);
      expect(r.stats).toEqual({
        ponPorts: 2,
        onusSeen: 4,
        mapped: 3,
        unknownOnus: 1,
        missingOnus: 1,
        unparsedOids: 0,
        failedWalks: 0,
      });
      expect(r.unknownSample).toEqual(["1/1/1:3"]);
    } finally {
      client.close();
    }
  });

  it("hanya status (tanpa redaman) bila redaman belum jatuh tempo", async () => {
    const { target } = await fixture();
    const client = createNetSnmpClient({ host: target.host, port: target.port, community: target.community, timeoutMs: 2000 });
    try {
      const mapping = await loadOnuMapping(db, target.ponPorts);
      const r = await pollOlt(client, target, mapping, { state: true, optical: false }, agent.profile, new Date());
      expect(r.stateRows).toHaveLength(3);
      expect(r.opticalRows).toEqual([]);
    } finally {
      client.close();
    }
  });

  it("runOltJob menyimpan baris ke onu_state_samples & onu_optical (batch)", async () => {
    const { target, a } = await fixture();
    const job = await runOltJob(
      { db, snmpFactory: createNetSnmpClient, routerReader: readRouter },
      target,
      { state: true, optical: true },
      { enabled: true, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 2000, maxConcurrentDevices: 2 },
      { write: true },
    );
    expect(job.written).toEqual({ state: 3, optical: 2 });
    expect(job.profile.verified).toBe(false);
    const states = await db.select().from(onuStateSamples);
    expect(states).toHaveLength(3);
    const [optical] = await db.select().from(onuOptical).where(eq(onuOptical.subscriptionId, a.id));
    expect(optical).toMatchObject({ onuRxDbm: -20, oltRxDbm: -21.549, onuTxDbm: 2, temperatureC: null });
  });

  it("community salah -> timeout tanpa membocorkan community", async () => {
    const { target } = await fixture();
    const client = createNetSnmpClient({ host: target.host, port: target.port, community: "salah-komunitas", timeoutMs: 300, retries: 0 });
    try {
      const err = await pollOlt(client, target, new Map(), { state: true, optical: false }, agent.profile, new Date()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/timeout/);
      expect((err as Error).message).not.toContain("salah-komunitas");
    } finally {
      client.close();
    }
  });
});
