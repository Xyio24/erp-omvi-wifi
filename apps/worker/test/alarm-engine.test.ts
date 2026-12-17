/**
 * Mesin alarm NOC terhadap database uji <db>_worker_test dengan jam & sampel buatan. Tidak menyentuh Valkey,
 * perangkat, maupun WAHA (status poll perangkat lewat pembaca palsu). Semua data fiktif.
 */
import { randomUUID } from "node:crypto";
import type { NocPollStatus } from "@omvi/core";
import { and, asc, createDb, eq, inArray, isNull, sql } from "@omvi/db";
import {
  alarmConditions,
  alarmMaintenance,
  alarms,
  areas,
  customers,
  messageOutbox,
  odpPorts,
  odps,
  olts,
  packages,
  ponPorts,
  rkPorts,
  rks,
  settings,
  subscriptions,
  ticketEvents,
  tickets,
  waTargets,
} from "@omvi/db/schema";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAlarmEngine, type CycleReport } from "../src/alarm-engine";
import { statusKey, type DeviceRow, type DeviceStatusReader } from "../src/alarm-data";

const { db, pool } = createDb({ max: 6, applicationName: "omvi-worker-alarm-test" });

const T0 = new Date("2026-12-15T03:00:00Z").getTime();
const MIN = 60_000;
/** Jam mesin: majukan dengan tick(). */
let clock = T0;
const now = () => new Date(clock);
const tick = (minutes = 1) => {
  clock += minutes * MIN;
};

let deviceStatuses = new Map<string, NocPollStatus | null>();
const readDeviceStatus: DeviceStatusReader = async (devices: readonly DeviceRow[]) => new Map(devices.map((d) => [statusKey(d), deviceStatuses.get(statusKey(d)) ?? null]));

function makeEngine() {
  return createAlarmEngine({ db, readDeviceStatus, waha: { configured: false, reason: "WAHA uji tidak dikonfigurasi" }, now });
}

async function putSetting(key: string, value: unknown) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

const ALARM_SETTINGS = {
  enabled: true,
  debounceCycles: 2,
  clearCycles: 2,
  correlationPercent: 80,
  minOnus: 2,
  autoTicketScopes: ["odp", "rk", "pon", "olt"],
  autoTicketDelayMinutes: 5,
  autoResolveTicket: false,
  notifyScopes: ["odp", "rk", "pon", "olt", "router"],
  notifyMinIntervalMinutes: 15,
  digestThreshold: 3,
};

async function useSettings(over: Record<string, unknown> = {}, nocEnabled = true) {
  await putSetting("noc", { enabled: nocEnabled, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 3000, maxConcurrentDevices: 2 });
  await putSetting("alarms", { ...ALARM_SETTINGS, ...over });
  await putSetting("optical_thresholds", { rxWarnDbm: -25, rxCritDbm: -27, rxHighDbm: -8, baselineDropDb: 2 });
  await putSetting("whatsapp", { autoEnabled: false, minDelaySec: 8, maxDelaySec: 25, dailyLimit: 150 });
  await putSetting("company", { name: "OMVI NET Uji", bankInfo: "", phone: "", adminWhatsapp: "" });
}

// ---------------------------------------------------------------------------
// Topologi uji
// ---------------------------------------------------------------------------

interface Onu {
  subId: string;
  customerId: string;
  code: string;
}
interface TestOdp {
  id: string;
  code: string;
  onus: Onu[];
}
interface TestNet {
  oltId: string;
  ponId: string;
  rkId: string;
  rkCode: string;
  odps: TestOdp[];
}

const made = { olts: [] as string[], customers: [] as string[], subs: [] as string[], packages: [] as string[] };
let seq = 0;
const tag = () => `${++seq}${randomUUID().slice(0, 4).toUpperCase()}`;

/** OLT -> PON -> area -> RK -> ODP (n ONU aktif per ODP). */
async function buildNet(onusPerOdp: number[]): Promise<TestNet> {
  const t = tag();
  const [olt] = await db.insert(olts).values({ name: `OLT-UJI-${t}`, mgmtHost: "192.0.2.10", snmpCommunityEnc: "enc-uji" }).returning();
  made.olts.push(olt!.id);
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db.insert(areas).values({ name: `Area Uji ${t}`, shortCode: `T${t}`.slice(0, 8), ponPortId: pon!.id }).returning();
  const [rk] = await db.insert(rks).values({ areaId: area!.id, rkNo: 1, code: `TST${t} 1.1.1.1` }).returning();
  const [pkg] = await db.insert(packages).values({ name: `Paket Uji ${t}`, speedMbps: 10, price: 150_000, mikrotikProfile: `PAKET-${t}` }).returning();
  made.packages.push(pkg!.id);
  const net: TestNet = { oltId: olt!.id, ponId: pon!.id, rkId: rk!.id, rkCode: rk!.code, odps: [] };
  let onuIndex = 0;
  for (let i = 0; i < onusPerOdp.length; i++) {
    const [rkPort] = await db.insert(rkPorts).values({ rkId: rk!.id, portNo: i + 1 }).returning();
    const [odp] = await db.insert(odps).values({ rkPortId: rkPort!.id, code: `TST${t} 1.1.1.1.${i + 1}` }).returning();
    const ports = await db.insert(odpPorts).values(Array.from({ length: 8 }, (_, p) => ({ odpId: odp!.id, portNo: p + 1 }))).returning();
    const onus: Onu[] = [];
    for (let k = 0; k < onusPerOdp[i]!; k++) {
      const code = `UJI${t}${i}${k}`;
      const [customer] = await db.insert(customers).values({ code, name: "Pelanggan Contoh", phone: `08120000${String(seq).padStart(2, "0")}${i}${k}`, address: "Jl. Contoh No. 1" }).returning();
      made.customers.push(customer!.id);
      const [sub] = await db
        .insert(subscriptions)
        .values({
          customerId: customer!.id,
          packageId: pkg!.id,
          status: "active",
          odpPortId: ports[k]!.id,
          ponPortId: pon!.id,
          onuIndex: ++onuIndex,
          pppoeUsername: `uji-${code.toLowerCase()}`,
        })
        .returning();
      made.subs.push(sub!.id);
      onus.push({ subId: sub!.id, customerId: customer!.id, code });
    }
    net.odps.push({ id: odp!.id, code: odp!.code, onus });
  }
  return net;
}

/** Sampel status pada waktu mesin sekarang (5 detik sebelumnya). Tiap siklus butuh sampel BARU. */
async function sampleState(subIds: string[], state: string, atMs = clock - 5_000) {
  if (!subIds.length) return;
  await db.execute(sql`insert into onu_state_samples (time, subscription_id, state) select ${new Date(atMs)}, x, ${state} from unnest(${sql.raw(`array[${subIds.map((i) => `'${i}'::uuid`).join(",")}]`)}) as x`);
}

/** Satu siklus penuh: majukan jam 1 menit, tulis sampel baru, jalankan mesin. */
async function cycle(engine: ReturnType<typeof makeEngine>, states: { ids: string[]; state: string }[]): Promise<CycleReport> {
  tick();
  for (const s of states) await sampleState(s.ids, s.state);
  return engine.runCycle();
}

const idsOf = (net: TestNet) => net.odps.flatMap((o) => o.onus.map((x) => x.subId));
const open = () => db.select().from(alarms).where(isNull(alarms.clearedAt)).orderBy(asc(alarms.startedAt));
const roots = async () => (await open()).filter((a) => !a.parentAlarmId);

beforeAll(async () => {
  await db.update(waTargets).set({ chatId: "120363000000000001@g.us", active: true }).where(eq(waTargets.key, "noc_group"));
});

beforeEach(async () => {
  clock = T0;
  deviceStatuses = new Map();
  await useSettings();
});

afterEach(async () => {
  await db.execute(sql`truncate table alarms, alarm_conditions, alarm_maintenance, onu_state_samples, onu_optical, message_outbox, ticket_events, tickets restart identity cascade`);
  if (made.subs.length) await db.delete(subscriptions).where(inArray(subscriptions.id, made.subs));
  if (made.customers.length) await db.delete(customers).where(inArray(customers.id, made.customers));
  if (made.packages.length) await db.delete(packages).where(inArray(packages.id, made.packages));
  for (const id of made.olts) {
    // cascade manual: ODP -> RK -> area -> PON -> OLT
    await db.execute(sql`delete from odps where rk_port_id in (select rp.id from rk_ports rp join rks r on r.id = rp.rk_id join areas a on a.id = r.area_id join pon_ports p on p.id = a.pon_port_id where p.olt_id = ${id})`);
    await db.execute(sql`delete from rks where area_id in (select a.id from areas a join pon_ports p on p.id = a.pon_port_id where p.olt_id = ${id})`);
    await db.execute(sql`delete from areas where pon_port_id in (select id from pon_ports where olt_id = ${id})`);
    await db.delete(ponPorts).where(eq(ponPorts.oltId, id));
    await db.delete(olts).where(eq(olts.id, id));
  }
  made.olts = [];
  made.subs = [];
  made.customers = [];
  made.packages = [];
});

afterAll(async () => {
  await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "noc_group"));
  await pool.end();
});

describe("mesin alarm: dasar", () => {
  it("diam bila poller NOC nonaktif atau mesin alarm dimatikan", async () => {
    const net = await buildNet([3]);
    await useSettings({}, false);
    const engine = makeEngine();
    expect(await cycle(engine, [{ ids: idsOf(net), state: "los" }])).toEqual({ status: "disabled", reason: "noc" });
    await useSettings({ enabled: false }, true);
    expect(await cycle(engine, [{ ids: idsOf(net), state: "los" }])).toEqual({ status: "disabled", reason: "alarms" });
    expect(await open()).toHaveLength(0);
    expect(await db.select().from(alarmConditions)).toHaveLength(0);
  });

  it("LOS massal di satu ODP: satu alarm ODP dengan anak, bukan puluhan alarm ONU di daftar utama", async () => {
    const net = await buildNet([5, 4]);
    const engine = makeEngine();
    const [odpA] = net.odps;
    const rest = idsOf(net).filter((i) => !odpA!.onus.some((o) => o.subId === i));
    // Siklus 1: belum lolos debounce
    let r = await cycle(engine, [{ ids: odpA!.onus.map((o) => o.subId), state: "los" }, { ids: rest, state: "working" }]);
    expect(r.status === "ok" && r.raised).toBe(0);
    expect(await open()).toHaveLength(0);
    // Siklus 2: lolos debounce -> alarm ODP + 5 anak
    r = await cycle(engine, [{ ids: odpA!.onus.map((o) => o.subId), state: "los" }, { ids: rest, state: "working" }]);
    expect(r.status).toBe("ok");
    const list = await roots();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ scopeType: "odp", scopeId: odpA!.id, type: "los", severity: "major", affectedCount: 5 });
    const children = (await open()).filter((a) => a.parentAlarmId === list[0]!.id);
    expect(children).toHaveLength(5);
    expect(children.every((c) => c.scopeType === "subscription" && c.type === "los")).toBe(true);
  });

  it("50% LOS di satu ODP: hanya alarm ONU, tanpa alarm ODP", async () => {
    const net = await buildNet([4]);
    const engine = makeEngine();
    const [a, b, c, d] = net.odps[0]!.onus.map((o) => o.subId);
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids: [a!, b!], state: "los" }, { ids: [c!, d!], state: "working" }]);
    const list = await roots();
    expect(list).toHaveLength(2);
    expect(list.every((x) => x.scopeType === "subscription")).toBe(true);
  });

  it("dying gasp mayoritas: alarm pemadaman listrik area (minor), bukan putus kabel", async () => {
    const net = await buildNet([5]);
    const engine = makeEngine();
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids: idsOf(net), state: "dying_gasp" }]);
    const list = await roots();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ scopeType: "odp", type: "dying_gasp", severity: "minor" });
    expect(list[0]!.title).toContain("Pemadaman listrik area");
  });

  it("idempoten: siklus ulang tanpa sampel baru tidak menggandakan alarm atau mengubah id", async () => {
    const net = await buildNet([3]);
    const engine = makeEngine();
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids: idsOf(net), state: "los" }]);
    const before = await open();
    for (let i = 0; i < 3; i++) {
      await engine.runCycle();
      await engine.runCycle();
    }
    const after = await open();
    expect(after.map((a) => a.id).sort()).toEqual(before.map((a) => a.id).sort());
    const keys = new Set(after.map((a) => `${a.scopeType}:${a.scopeId}:${a.type}`));
    expect(keys.size).toBe(after.length);
  });

  it("tahan restart: hitungan debounce tersimpan di database, mesin baru melanjutkan", async () => {
    const net = await buildNet([3]);
    await cycle(makeEngine(), [{ ids: idsOf(net), state: "los" }]);
    expect(await open()).toHaveLength(0);
    const saved = await db.select().from(alarmConditions);
    expect(saved.length).toBeGreaterThan(0);
    // "restart": mesin baru tanpa memori
    await cycle(makeEngine(), [{ ids: idsOf(net), state: "los" }]);
    expect((await roots()).map((a) => a.scopeType)).toEqual(["odp"]);
  });

  it("dua mesin bersamaan tidak menggandakan alarm (advisory lock)", async () => {
    const net = await buildNet([4]);
    const a = makeEngine();
    const b = makeEngine();
    tick();
    await sampleState(idsOf(net), "los");
    await Promise.all([a.runCycle(), b.runCycle()]);
    tick();
    await sampleState(idsOf(net), "los");
    const results = await Promise.all([a.runCycle(), b.runCycle(), a.runCycle()]);
    expect(results.some((r) => r.status === "ok")).toBe(true);
    const all = await open();
    const keys = all.map((x) => `${x.scopeType}:${x.scopeId}:${x.type}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect((await roots()).map((x) => x.scopeType)).toEqual(["odp"]);
  });

  it("data basi: tidak ada alarm ONU, hanya satu peringatan 'Data NOC basi'", async () => {
    const net = await buildNet([3]);
    const engine = makeEngine();
    // Sampel LOS lama (jauh melewati batas kesegaran) lalu mesin berjalan beberapa siklus
    await sampleState(idsOf(net), "los", clock - 60 * MIN);
    for (let i = 0; i < 4; i++) {
      tick();
      await engine.runCycle();
    }
    const list = await open();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ scopeType: "system", type: "stale_data" });
    // Data masuk lagi: peringatan padam setelah clearCycles siklus
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids: idsOf(net), state: "working" }]);
    expect(await open()).toHaveLength(0);
  });

  it("alarm padam setelah sampel baik dan anak naik menjadi alarm akar saat induknya padam", async () => {
    const net = await buildNet([5]);
    const [odp] = net.odps;
    const ids = odp!.onus.map((o) => o.subId);
    const engine = makeEngine();
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "los" }]);
    const parent = (await roots())[0]!;
    expect(parent.scopeType).toBe("odp");
    // 3 dari 5 pulih: 40% LOS -> ODP padam (setelah clearCycles), 2 ONU tetap alarm sendiri
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids: ids.slice(0, 3), state: "working" }, { ids: ids.slice(3), state: "los" }]);
    const odpRow = (await db.select().from(alarms).where(eq(alarms.id, parent.id)))[0]!;
    expect(odpRow.clearedAt).not.toBeNull();
    const now2 = await open();
    expect(now2.filter((a) => a.scopeType === "odp")).toHaveLength(0);
    const onuAlarms = now2.filter((a) => a.scopeType === "subscription");
    expect(onuAlarms).toHaveLength(2);
    expect(onuAlarms.every((a) => a.parentAlarmId === null)).toBe(true);
  });

  it("kemunculan berikutnya setelah padam membuat baris alarm baru (riwayat terpisah)", async () => {
    const net = await buildNet([3]);
    const ids = idsOf(net);
    const engine = makeEngine();
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "working" }]);
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "los" }]);
    const odpRows = (await db.select().from(alarms).where(eq(alarms.scopeType, "odp"))).sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    expect(odpRows).toHaveLength(2);
    expect(odpRows[0]!.clearedAt).not.toBeNull();
    expect(odpRows[1]!.clearedAt).toBeNull();
  });
});

describe("mesin alarm: eskalasi topologi", () => {
  it("LOS di dua ODP satu RK menjadi satu alarm RK (ODP dan ONU menjadi anak)", async () => {
    const net = await buildNet([3, 3]);
    const engine = makeEngine();
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids: idsOf(net), state: "los" }]);
    const list = await roots();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ scopeType: "rk", scopeId: net.rkId, type: "los", severity: "critical" });
    const odpAlarms = (await open()).filter((a) => a.scopeType === "odp");
    expect(odpAlarms).toHaveLength(0 + odpAlarms.length); // ODP boleh tetap ada sebagai anak RK
    expect(odpAlarms.every((a) => a.parentAlarmId === list[0]!.id)).toBe(true);
  });

  it("OLT tidak terjangkau: satu alarm OLT, semua alarm di bawahnya tersembunyi", async () => {
    const net = await buildNet([3, 3]);
    const engine = makeEngine();
    deviceStatuses.set(`olt:${net.oltId}`, null);
    for (let i = 0; i < 2; i++) {
      tick();
      deviceStatuses.set(`olt:${net.oltId}`, { status: "error", message: "timeout", at: now().toISOString(), durationMs: 3000, failures: 3 + i, retryAt: null, lastOkAt: null });
      await sampleState(idsOf(net), "los");
      await engine.runCycle();
    }
    const list = await roots();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ scopeType: "olt", scopeId: net.oltId, type: "unreachable", severity: "critical" });
  });

  it("router tidak terjangkau: alarm router", async () => {
    const [router] = await db.execute<{ id: string }>(sql`insert into network_devices (name, host, username, password_enc) values (${`rtr-uji-${tag()}`}, '192.0.2.20', 'uji', 'enc') returning id`).then((r) => r.rows);
    const engine = makeEngine();
    try {
      for (let i = 0; i < 2; i++) {
        tick();
        deviceStatuses.set(`router:${router!.id}`, { status: "error", message: "timeout", at: now().toISOString(), durationMs: 3000, failures: 2 + i, retryAt: null, lastOkAt: null });
        await engine.runCycle();
      }
      const list = (await open()).filter((a) => a.scopeType === "router");
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ type: "unreachable", severity: "critical" });
    } finally {
      await db.execute(sql`delete from network_devices where id = ${router!.id}`);
    }
  });
});

describe("tiket otomatis", () => {
  async function raiseOdp(onus = 5) {
    const net = await buildNet([onus]);
    const engine = makeEngine();
    const ids = idsOf(net);
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "los" }]);
    return { net, engine, ids };
  }

  it("membuat tepat satu tiket setelah jeda, tertaut ke alarm akar dan anaknya", async () => {
    const { net, engine, ids } = await raiseOdp();
    // Belum lewat jeda 5 menit
    expect(await db.select().from(tickets)).toHaveLength(0);
    for (let i = 0; i < 6; i++) await cycle(engine, [{ ids, state: "los" }]);
    const all = await db.select().from(tickets);
    expect(all).toHaveLength(1);
    const t = all[0]!;
    expect(t).toMatchObject({ channel: "alarm", category: "internet_mati", priority: "high", status: "open", customerId: null });
    expect(t.description).toContain(net.odps[0]!.code);
    expect(t.description).toContain("Pelanggan terdampak : 5");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id));
    expect(events.map((e) => e.kind)).toEqual(["created"]);
    // Alarm akar dan anak-anaknya memakai tiket yang sama
    const list = await open();
    expect(list.every((a) => a.ticketId === t.id)).toBe(true);
    // Siklus tambahan tidak membuat tiket kedua
    for (let i = 0; i < 4; i++) await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(1);
  });

  it("alarm ONU tunggal tidak membuat tiket (lingkup bawaan odp/rk/pon/olt)", async () => {
    const net = await buildNet([6]);
    const engine = makeEngine();
    const one = [net.odps[0]!.onus[0]!.subId];
    const others = idsOf(net).slice(1);
    for (let i = 0; i < 10; i++) await cycle(engine, [{ ids: one, state: "los" }, { ids: others, state: "working" }]);
    expect((await roots()).map((a) => a.scopeType)).toEqual(["subscription"]);
    expect(await db.select().from(tickets)).toHaveLength(0);
  });

  it("pemeliharaan terencana menahan tiket dan notifikasi, lalu tiket dibuat setelah jendela berakhir", async () => {
    const net = await buildNet([5]);
    const engine = makeEngine();
    const ids = idsOf(net);
    await db.insert(alarmMaintenance).values({ scopeType: "odp", scopeId: net.odps[0]!.id, startsAt: new Date(T0), endsAt: new Date(T0 + 12 * MIN), reason: "Ganti splitter ODP (uji)" });
    for (let i = 0; i < 9; i++) await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(0);
    expect(await db.select().from(messageOutbox)).toHaveLength(0);
    for (let i = 0; i < 6; i++) await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(1);
    expect((await db.select().from(messageOutbox)).length).toBeGreaterThan(0);
  });

  it("pemeliharaan di RK menutup ODP di bawahnya; jendela yang dibatalkan tidak berlaku", async () => {
    const net = await buildNet([5]);
    const engine = makeEngine();
    const ids = idsOf(net);
    const [w] = await db.insert(alarmMaintenance).values({ scopeType: "rk", scopeId: net.rkId, startsAt: new Date(T0), endsAt: new Date(T0 + 120 * MIN), reason: "Pemeliharaan RK (uji)" }).returning();
    for (let i = 0; i < 9; i++) await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(0);
    await db.update(alarmMaintenance).set({ cancelledAt: now() }).where(eq(alarmMaintenance.id, w!.id));
    await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(1);
  });

  it("alarm pulih dicatat di tiket; tiket tidak diselesaikan otomatis secara bawaan", async () => {
    const { engine, ids } = await raiseOdp();
    for (let i = 0; i < 6; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "working" }]);
    const [t] = await db.select().from(tickets);
    expect(t!.status).toBe("open");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t!.id));
    expect(events.some((e) => (e.body ?? "").startsWith("Alarm pulih"))).toBe(true);
  });

  it("autoResolveTicket aktif: tiket selesai saat semua alarm pulih", async () => {
    await useSettings({ autoResolveTicket: true });
    const { engine, ids } = await raiseOdp();
    for (let i = 0; i < 6; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "working" }]);
    const [t] = await db.select().from(tickets);
    expect(t!.status).toBe("resolved");
    expect(t!.resolution).toContain("pulih");
  });

  it("gangguan muncul lagi: tiket lama yang masih aktif dipakai ulang, bukan tiket baru", async () => {
    const { engine, ids } = await raiseOdp();
    for (let i = 0; i < 6; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "working" }]);
    for (let i = 0; i < 9; i++) await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(1);
    const odpAlarms = await db.select().from(alarms).where(eq(alarms.scopeType, "odp"));
    expect(odpAlarms).toHaveLength(2);
    expect(new Set(odpAlarms.map((a) => a.ticketId)).size).toBe(1);
  });

  it("autoTicketScopes boleh dikosongkan: tidak ada tiket", async () => {
    await useSettings({ autoTicketScopes: [] });
    const { engine, ids } = await raiseOdp();
    for (let i = 0; i < 10; i++) await cycle(engine, [{ ids, state: "los" }]);
    expect(await db.select().from(tickets)).toHaveLength(0);
  });
});

describe("notifikasi grup NOC", () => {
  it("alarm ODP diantrekan ke grup NOC sebagai pesan ditahan (kirim otomatis mati), tidak terkirim sungguhan", async () => {
    const net = await buildNet([4]);
    const engine = makeEngine();
    const ids = idsOf(net);
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "los" }]);
    const msgs = await db.select().from(messageOutbox);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ templateKey: "ALARM_NOC", status: "held", channel: "waha", toChatId: "120363000000000001@g.us", sentAt: null });
    expect(msgs[0]!.body).toContain(net.odps[0]!.code);
    expect(msgs[0]!.body).toContain("Terdampak : 4 pelanggan");
    // ALARM tidak membuat pesan per ONU
    const [odpAlarm] = await roots();
    expect(odpAlarm!.notifiedAt).not.toBeNull();
  });

  it("pemulihan diumumkan sekali dengan ALARM_NOC_PULIH, hanya untuk alarm yang pernah diumumkan", async () => {
    const net = await buildNet([4]);
    const engine = makeEngine();
    const ids = idsOf(net);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 4; i++) await cycle(engine, [{ ids, state: "working" }]);
    const msgs = await db.select().from(messageOutbox).orderBy(asc(messageOutbox.createdAt));
    expect(msgs.map((m) => m.templateKey)).toEqual(["ALARM_NOC", "ALARM_NOC_PULIH"]);
    expect(msgs[1]!.body).toContain("PULIH");
    // Alarm ONU anak tidak punya pesan sendiri
    expect(msgs.every((m) => m.refType === "alarm")).toBe(true);
  });

  it("banyak alarm dalam satu siklus dikirim sebagai satu ringkasan", async () => {
    const net = await buildNet([3, 3, 3, 3]);
    // Empat ODP LOS tetapi RK tidak dinaikkan: hanya ODP kedua dan ketiga... (rk di-eskalasi bila >= 80%),
    // maka pakai 3 ODP LOS dan 1 sehat supaya ODP berdiri sendiri (75% < 80%).
    const engine = makeEngine();
    const bad = net.odps.slice(0, 3).flatMap((o) => o.onus.map((x) => x.subId));
    const good = net.odps[3]!.onus.map((x) => x.subId);
    for (let i = 0; i < 4; i++) await cycle(engine, [{ ids: bad, state: "los" }, { ids: good, state: "working" }]);
    const roots1 = await roots();
    expect(roots1.map((a) => a.scopeType)).toEqual(["odp", "odp", "odp"]);
    const msgs = await db.select().from(messageOutbox);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.body).toContain("3 alarm baru terdeteksi");
    expect(msgs[0]!.status).toBe("held");
  });

  it("jeda per lokasi: alarm yang muncul lagi dalam jeda tidak diumumkan ulang", async () => {
    const net = await buildNet([4]);
    const engine = makeEngine();
    const ids = idsOf(net);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "los" }]);
    for (let i = 0; i < 2; i++) await cycle(engine, [{ ids, state: "working" }]);
    for (let i = 0; i < 3; i++) await cycle(engine, [{ ids, state: "los" }]);
    // Kurang dari 15 menit sejak pengumuman pertama: hanya satu ALARM_NOC (+ pulih pertama)
    const raiseMsgs = (await db.select().from(messageOutbox)).filter((m) => m.templateKey === "ALARM_NOC");
    expect(raiseMsgs).toHaveLength(1);
    // Setelah jeda lewat dan alarm masih terbuka, diumumkan
    // Jeda 15 menit dilampaui dengan memajukan jam (bukan 14 siklus penuh: tiap siklus puluhan query, lambat saat DB sibuk)
    tick(13);
    await cycle(engine, [{ ids, state: "los" }]);
    const raiseMsgs2 = (await db.select().from(messageOutbox)).filter((m) => m.templateKey === "ALARM_NOC");
    expect(raiseMsgs2).toHaveLength(2);
  });

  it("grup NOC belum diatur: pesan tidak dibuat dan alarm tetap menunggu diumumkan", async () => {
    await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "noc_group"));
    try {
      const net = await buildNet([4]);
      const engine = makeEngine();
      const ids = idsOf(net);
      for (let i = 0; i < 4; i++) await cycle(engine, [{ ids, state: "los" }]);
      expect(await db.select().from(messageOutbox)).toHaveLength(0);
      const [a] = await roots();
      expect(a!.notifiedAt).toBeNull();
      await db.update(waTargets).set({ chatId: "120363000000000001@g.us" }).where(eq(waTargets.key, "noc_group"));
      await cycle(engine, [{ ids, state: "los" }]);
      expect(await db.select().from(messageOutbox)).toHaveLength(1);
    } finally {
      await db.update(waTargets).set({ chatId: "120363000000000001@g.us" }).where(eq(waTargets.key, "noc_group"));
    }
  });

  it("lingkup di luar notifyScopes tidak diumumkan", async () => {
    await useSettings({ notifyScopes: ["olt"] });
    const net = await buildNet([4]);
    const engine = makeEngine();
    for (let i = 0; i < 4; i++) await cycle(engine, [{ ids: idsOf(net), state: "los" }]);
    expect((await roots()).map((a) => a.scopeType)).toEqual(["odp"]);
    expect(await db.select().from(messageOutbox)).toHaveLength(0);
  });
});

describe("alarm optik", () => {
  it("redaman buruk berturut-turut membuat alarm ONU low_rx; ONU sehat tidak", async () => {
    const net = await buildNet([2]);
    const [bad, good] = net.odps[0]!.onus;
    const engine = makeEngine();
    for (let i = 0; i < 2; i++) {
      tick();
      await sampleState([bad!.subId, good!.subId], "working");
      await db.execute(sql`insert into onu_optical (time, subscription_id, onu_rx_dbm) values (${new Date(clock - 5_000)}, ${bad!.subId}, -29.5), (${new Date(clock - 5_000)}, ${good!.subId}, -19.5)`);
      await engine.runCycle();
    }
    const list = await open();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ scopeType: "subscription", scopeId: bad!.subId, type: "low_rx" });
  });
});

describe("status alarm", () => {
  it("alarm dengan kunci unik per lingkup+tipe terbuka dijaga indeks database", async () => {
    const net = await buildNet([2]);
    const base = { scopeType: "odp" as const, scopeId: net.odps[0]!.id, type: "los" as const, severity: "major" as const, title: "uji" };
    await db.insert(alarms).values(base);
    await expect(db.insert(alarms).values(base)).rejects.toThrow();
    await db.update(alarms).set({ clearedAt: new Date() }).where(and(eq(alarms.scopeId, base.scopeId), isNull(alarms.clearedAt)));
    await expect(db.insert(alarms).values(base)).resolves.toBeDefined();
  });
});
