import { describe, expect, it } from "vitest";
import {
  activeMaintenance,
  advanceCounters,
  alarmDigestVariables,
  alarmFreshness,
  alarmKey,
  alarmMessageVariables,
  alarmRecoveryVariables,
  alarmSettingsSchema,
  alarmTicketTexts,
  autoTicketDue,
  buildTopologyIndex,
  classifyOnuState,
  conditionActive,
  DEFAULT_ALARM_SETTINGS,
  evaluateAlarms,
  formatAlarmDuration,
  observeDevice,
  observeOnu,
  planAlarmChanges,
  SYSTEM_SCOPE_ID,
  type AlarmSettings,
  type ConditionRow,
  type DesiredAlarm,
  type DeviceInput,
  type OnuInput,
  type OpenAlarmState,
  type TopologyData,
} from "../src/alarms";
import { DEFAULT_NOC_SETTINGS } from "../src/noc";
import { DEFAULT_OPTICAL_THRESHOLDS } from "../src/optical";

// ---------------------------------------------------------------------------
// Topologi fiktif: 1 OLT, 1 PON, 2 RK; RK A punya ODP A1 & A2 (4 ONU masing-masing),
// RK B punya ODP B1 (4), B2 (4) dan ODP terusan B3 (2 ONU) di belakang B2.
// ---------------------------------------------------------------------------

const id = (prefix: string, n: number) => `${prefix}-0000-0000-0000-${String(n).padStart(12, "0")}`;
const OLT = id("a0000001", 1);
const PON = id("b0000001", 1);
const RK_A = id("c0000001", 1);
const RK_B = id("c0000001", 2);
const ODP_A1 = id("d0000001", 1);
const ODP_A2 = id("d0000001", 2);
const ODP_B1 = id("d0000001", 3);
const ODP_B2 = id("d0000001", 4);
const ODP_B3 = id("d0000001", 5);

let nOnu = 0;
const makeOnus = (odpId: string, count: number, tag: string) =>
  Array.from({ length: count }, (_, i) => ({ subscriptionId: id("e0000001", ++nOnu), label: `${tag}${i + 1}`, odpId, ponPortId: PON }));

function topologyData(): TopologyData {
  nOnu = 0;
  return {
    olts: [{ id: OLT, name: "OLT-UJI" }],
    pons: [{ id: PON, code: "TSTM 1.1.1", oltId: OLT }],
    rks: [
      { id: RK_A, code: "TSTM 1.1.1.1", ponPortId: PON },
      { id: RK_B, code: "TSTM 1.1.1.2", ponPortId: PON },
    ],
    odps: [
      { id: ODP_A1, code: "TSTM 1.1.1.1.1", parentOdpId: null, rkId: RK_A },
      { id: ODP_A2, code: "TSTM 1.1.1.1.2", parentOdpId: null, rkId: RK_A },
      { id: ODP_B1, code: "TSTM 1.1.1.2.1", parentOdpId: null, rkId: RK_B },
      { id: ODP_B2, code: "TSTM 1.1.1.2.2", parentOdpId: null, rkId: RK_B },
      { id: ODP_B3, code: "TSTM 1.1.1.2.2.1", parentOdpId: ODP_B2, rkId: null },
    ],
    onus: [
      ...makeOnus(ODP_A1, 4, "A1-"),
      ...makeOnus(ODP_A2, 4, "A2-"),
      ...makeOnus(ODP_B1, 4, "B1-"),
      ...makeOnus(ODP_B2, 4, "B2-"),
      ...makeOnus(ODP_B3, 2, "B3-"),
    ],
  };
}

/** Pengganti database untuk tes: menyimpan hitungan debounce & alarm terbuka, menjalankan satu siklus per tick. */
class Sim {
  readonly data = topologyData();
  readonly topology = buildTopologyIndex(this.data);
  settings: AlarmSettings = { ...DEFAULT_ALARM_SETTINGS };
  now = new Date("2026-12-15T03:00:00Z");
  conditions = new Map<string, ConditionRow>();
  open = new Map<string, OpenAlarmState>();
  states = new Map<string, { state: string; rx?: number | null; baseline?: number | null }>();
  devices: DeviceInput[] = [{ scopeType: "olt", scopeId: OLT, name: "OLT-UJI", status: "ok", at: this.now, failures: 0 }];
  /** false = poller mati: sampel tidak diperbarui (tetap bertanda waktu lama). */
  feed = true;
  private lastSampleAt = new Map<string, Date>();
  nextId = 0;

  constructor() {
    for (const o of this.data.onus) this.states.set(o.subscriptionId, { state: "working", rx: -20, baseline: -20 });
  }

  sub(label: string): string {
    return this.data.onus.find((o) => o.label === label)!.subscriptionId;
  }
  set(label: string, state: string, rx?: number | null) {
    this.states.set(this.sub(label), { state, rx: rx ?? -20, baseline: -20 });
  }
  setAll(prefix: string, state: string) {
    for (const o of this.data.onus) if (o.label.startsWith(prefix)) this.states.set(o.subscriptionId, { state, rx: -20, baseline: -20 });
  }

  tick(minutes = 1) {
    this.now = new Date(this.now.getTime() + minutes * 60_000);
    const onus: OnuInput[] = this.data.onus.map((o) => {
      if (this.feed) this.lastSampleAt.set(o.subscriptionId, this.now);
      const at = this.lastSampleAt.get(o.subscriptionId) ?? null;
      const s = this.states.get(o.subscriptionId)!;
      return { subscriptionId: o.subscriptionId, state: s.state, stateAt: at, rxDbm: s.rx ?? null, opticalAt: at, baselineDbm: s.baseline ?? null };
    });
    const out = evaluateAlarms({
      now: this.now,
      settings: this.settings,
      thresholds: DEFAULT_OPTICAL_THRESHOLDS,
      freshness: alarmFreshness(DEFAULT_NOC_SETTINGS),
      topology: this.topology,
      onus,
      devices: this.devices,
      conditions: [...this.conditions.values()],
      openAlarms: [...this.open.values()],
    });
    for (const r of out.conditions.remove) this.conditions.delete(alarmKey(r.scopeType, r.scopeId, r.type));
    for (const r of out.conditions.upsert) this.conditions.set(alarmKey(r.scopeType, r.scopeId, r.type), r);
    const plan = planAlarmChanges(out.desired, [...this.open.values()]);
    for (const c of plan.clear) this.open.delete(alarmKey(c.scopeType, c.scopeId, c.type));
    for (const r of plan.raise) this.open.set(r.key, this.toOpen(r));
    for (const u of plan.update) this.open.set(u.next.key, { ...this.toOpen(u.next), id: u.open.id });
    return { out, plan };
  }
  private toOpen(d: DesiredAlarm): OpenAlarmState {
    return { id: `alarm-${++this.nextId}`, scopeType: d.scopeType, scopeId: d.scopeId, type: d.type, severity: d.severity, title: d.title, detail: d.detail, affectedCount: d.affectedCount, parentKey: d.parentKey };
  }
  run(n: number) {
    for (let i = 0; i < n; i++) this.tick();
  }
  all() {
    return [...this.open.values()];
  }
  roots() {
    return this.all().filter((a) => a.parentKey === null && a.scopeType !== "system");
  }
  find(scopeType: string, scopeId: string, type: string) {
    return this.open.get(`${scopeType}:${scopeId}:${type}`);
  }
}

describe("klasifikasi status & pengamatan ONU", () => {
  const fresh = alarmFreshness(DEFAULT_NOC_SETTINGS);
  const now = new Date("2026-12-15T03:00:00Z");
  const base: OnuInput = { subscriptionId: "s1", state: "working", stateAt: now, rxDbm: -20, opticalAt: now, baselineDbm: -19 };

  it("status ONU dipetakan ke kondisi", () => {
    expect(classifyOnuState("working")).toBe("ok");
    expect(classifyOnuState("los")).toBe("los");
    expect(classifyOnuState("dying_gasp")).toBe("dying_gasp");
    expect(classifyOnuState("offline")).toBe("offline");
    for (const s of ["logging", "sync_mib", "auth_failed", "unknown", "", null, undefined]) expect(classifyOnuState(s)).toBe("unknown");
  });

  it("ONU sehat tidak bermasalah", () => {
    const o = observeOnu(base, DEFAULT_OPTICAL_THRESHOLDS, now, fresh);
    expect(o.state.kind).toBe("ok");
    expect(o.optical.kind).toBe("ok");
  });

  it("redaman: kritis & peringatan = low_rx, terlalu kuat = high_rx, turun dari baseline saja = degraded", () => {
    const f = (rx: number, baseline: number | null) => observeOnu({ ...base, rxDbm: rx, baselineDbm: baseline }, DEFAULT_OPTICAL_THRESHOLDS, now, fresh).optical;
    expect(f(-28, -20)).toMatchObject({ kind: "low_rx", severity: "major" });
    expect(f(-25.5, -25)).toMatchObject({ kind: "low_rx", severity: "minor" });
    expect(f(-5, null)).toMatchObject({ kind: "high_rx" });
    // -23 masih di dalam ambang tetapi turun 3 dB dari baseline -20 (> 2 dB)
    expect(f(-23, -20)).toMatchObject({ kind: "degraded" });
    // turun tepat 2 dB = toleransi pengukuran
    expect(f(-22, -20).kind).toBe("ok");
  });

  it("sampel basi atau belum ada = tidak diketahui (bukan baik, bukan buruk)", () => {
    const old = new Date(now.getTime() - 60 * 60_000);
    const o = observeOnu({ ...base, state: "los", stateAt: old, opticalAt: old }, DEFAULT_OPTICAL_THRESHOLDS, now, fresh);
    expect(o.state).toMatchObject({ kind: "unknown", at: null, fresh: false });
    expect(o.optical.kind).toBe("unknown");
    expect(observeOnu({ ...base, stateAt: null, opticalAt: null }, DEFAULT_OPTICAL_THRESHOLDS, now, fresh).state.kind).toBe("unknown");
  });

  it("redaman ONU yang LOS/dying gasp tidak dinilai", () => {
    const o = observeOnu({ ...base, state: "dying_gasp", rxDbm: -40 }, DEFAULT_OPTICAL_THRESHOLDS, now, fresh);
    expect(o.state.kind).toBe("dying_gasp");
    expect(o.optical.kind).toBe("unknown");
  });

  it("perangkat: error dengan failures >= 1 = buruk; ok yang basi = tidak diketahui; error tanpa failures (dilewati) bukan putus", () => {
    const d: DeviceInput = { scopeType: "olt", scopeId: OLT, name: "x", status: "error", at: now, failures: 2 };
    expect(observeDevice(d, now, fresh.oltMaxAgeMs).kind).toBe("bad");
    expect(observeDevice({ ...d, failures: 0 }, now, fresh.oltMaxAgeMs).kind).toBe("unknown");
    expect(observeDevice({ ...d, status: "ok", failures: 0 }, now, fresh.oltMaxAgeMs).kind).toBe("ok");
    expect(observeDevice({ ...d, status: "ok", failures: 0, at: new Date(now.getTime() - 3_600_000) }, now, fresh.oltMaxAgeMs).kind).toBe("unknown");
    expect(observeDevice({ ...d, status: "unknown", at: null }, now, fresh.oltMaxAgeMs).kind).toBe("unknown");
  });
});

describe("debounce", () => {
  it("satu sampel dihitung sekali; sampel tanpa waktu atau lebih lama tidak mengubah hitungan", () => {
    const t1 = new Date("2026-12-15T03:01:00Z");
    const c1 = advanceCounters(undefined, true, t1);
    expect(c1).toMatchObject({ badCycles: 1, goodCycles: 0 });
    expect(advanceCounters(c1, true, t1)).toBe(c1);
    expect(advanceCounters(c1, true, new Date(t1.getTime() - 1000))).toBe(c1);
    expect(advanceCounters(c1, true, null)).toBe(c1);
    const c2 = advanceCounters(c1, false, new Date(t1.getTime() + 60_000));
    expect(c2).toMatchObject({ badCycles: 0, goodCycles: 1 });
  });

  it("naik setelah N sampel buruk, padam setelah M sampel baik", () => {
    expect(conditionActive({ badCycles: 1, goodCycles: 0, lastSampleAt: null }, false, 2, 2)).toBe(false);
    expect(conditionActive({ badCycles: 2, goodCycles: 0, lastSampleAt: null }, false, 2, 2)).toBe(true);
    expect(conditionActive({ badCycles: 0, goodCycles: 1, lastSampleAt: null }, true, 2, 2)).toBe(true);
    expect(conditionActive({ badCycles: 0, goodCycles: 2, lastSampleAt: null }, true, 2, 2)).toBe(false);
    expect(conditionActive(undefined, true, 2, 2)).toBe(true);
    expect(conditionActive(undefined, false, 2, 2)).toBe(false);
  });

  it("ONU LOS baru jadi alarm pada siklus ke-2, bukan ke-1", () => {
    const sim = new Sim();
    sim.set("A1-1", "los");
    sim.tick();
    expect(sim.all()).toHaveLength(0);
    sim.tick();
    expect(sim.all()).toHaveLength(1);
    expect(sim.find("subscription", sim.sub("A1-1"), "los")).toMatchObject({ severity: "minor", parentKey: null });
  });

  it("ONU yang naik-turun (flapping) tidak pernah menjadi alarm", () => {
    const sim = new Sim();
    for (let i = 0; i < 10; i++) {
      sim.set("A1-1", i % 2 === 0 ? "los" : "working");
      sim.tick();
    }
    expect(sim.all()).toHaveLength(0);
    // Baris hitungan tidak menumpuk untuk kondisi yang sudah baik
    expect(sim.conditions.size).toBeLessThanOrEqual(1);
  });

  it("alarm yang sudah terbuka bertahan saat satu sampel baik lalu padam setelah dua", () => {
    const sim = new Sim();
    sim.set("A1-1", "los");
    sim.run(2);
    expect(sim.all()).toHaveLength(1);
    sim.set("A1-1", "working");
    sim.tick();
    expect(sim.all()).toHaveLength(1);
    sim.set("A1-1", "los");
    sim.tick(); // kambuh: hitungan baik direset
    sim.set("A1-1", "working");
    sim.tick();
    expect(sim.all()).toHaveLength(1);
    sim.tick();
    expect(sim.all()).toHaveLength(0);
    // Hitungan dibersihkan setelah padam
    sim.tick();
    expect(sim.conditions.size).toBe(0);
  });

  it("mesin yang berjalan lebih sering dari poller tidak menghitung sampel yang sama dua kali", () => {
    const sim = new Sim();
    sim.set("A1-1", "los");
    sim.tick();
    // jalankan ulang tanpa sampel baru (waktu maju, tetapi sampel lama)
    sim.feed = false;
    sim.tick(0.5);
    sim.tick(0.5);
    expect(sim.all()).toHaveLength(0);
  });

  it("pengaturan debounceCycles dan clearCycles dihormati", () => {
    const sim = new Sim();
    sim.settings = { ...sim.settings, debounceCycles: 3, clearCycles: 1 };
    sim.set("A1-1", "offline");
    sim.run(2);
    expect(sim.all()).toHaveLength(0);
    sim.tick();
    expect(sim.find("subscription", sim.sub("A1-1"), "offline")).toBeDefined();
    sim.set("A1-1", "working");
    sim.tick();
    expect(sim.all()).toHaveLength(0);
  });

  it("redaman buruk menjadi alarm low_rx dengan detail RX", () => {
    const sim = new Sim();
    sim.set("B1-1", "working", -28.4);
    sim.run(2);
    const a = sim.find("subscription", sim.sub("B1-1"), "low_rx");
    expect(a).toMatchObject({ severity: "major" });
    expect(a!.detail).toContain("-28.4 dBm");
  });
});

describe("korelasi topologi", () => {
  it("LOS massal di satu ODP = SATU alarm ODP dengan ONU sebagai anak (bukan puluhan alarm)", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    const odp = sim.find("odp", ODP_A1, "los")!;
    expect(odp).toBeDefined();
    expect(odp).toMatchObject({ severity: "major", affectedCount: 4, parentKey: null });
    expect(odp.title).toContain("TSTM 1.1.1.1.1");
    const children = sim.all().filter((a) => a.scopeType === "subscription");
    expect(children).toHaveLength(4);
    expect(children.every((c) => c.parentKey === alarmKey("odp", ODP_A1, "los"))).toBe(true);
    expect(sim.roots()).toHaveLength(1);
  });

  it("50% ONU LOS = hanya alarm ONU, tidak ada alarm ODP", () => {
    const sim = new Sim();
    sim.set("A1-1", "los");
    sim.set("A1-2", "los");
    sim.run(3);
    expect(sim.all().filter((a) => a.scopeType === "odp")).toHaveLength(0);
    expect(sim.roots()).toHaveLength(2);
  });

  it("tepat di ambang 80%: 4 dari 5 ONU LOS (ODP terusan) cukup, 3 dari 5 tidak", () => {
    const sim = new Sim();
    // ODP B2 + terusan B3 = 6 ONU. 5 dari 6 = 83%
    sim.setAll("B2-", "los");
    sim.set("B3-1", "los");
    sim.run(2);
    expect(sim.find("odp", ODP_B2, "los")).toBeDefined();

    const sim2 = new Sim();
    sim2.setAll("B2-", "los"); // 4 dari 6 = 67%
    sim2.run(3);
    expect(sim2.find("odp", ODP_B2, "los")).toBeUndefined();
    // ODP terusan B3 sendiri sehat; 4 ONU di B2 menjadi alarm ONU biasa
    expect(sim2.roots()).toHaveLength(4);
  });

  it("minimal minOnus: ODP dengan satu ONU aktif tidak membuat alarm ODP", () => {
    const sim = new Sim();
    sim.settings = { ...sim.settings, minOnus: 3 };
    sim.set("B3-1", "los");
    sim.set("B3-2", "los"); // ODP B3 hanya punya 2 ONU < 3
    sim.run(2);
    expect(sim.all().filter((a) => a.scopeType === "odp")).toHaveLength(0);
    expect(sim.roots()).toHaveLength(2);
  });

  it("ODP terusan putus sendirian: alarm di ODP terusan, bukan di ODP induknya", () => {
    const sim = new Sim();
    sim.setAll("B3-", "los");
    sim.run(2);
    expect(sim.find("odp", ODP_B3, "los")).toBeDefined();
    expect(sim.find("odp", ODP_B2, "los")).toBeUndefined();
    expect(sim.roots()).toHaveLength(1);
  });

  it("ODP induk putus: ODP terusan menjadi anak alarm ODP induk", () => {
    const sim = new Sim();
    sim.setAll("B2-", "los");
    sim.setAll("B3-", "los");
    sim.run(2);
    const parent = sim.find("odp", ODP_B2, "los")!;
    expect(parent.affectedCount).toBe(6);
    expect(sim.find("odp", ODP_B3, "los")!.parentKey).toBe(parent.title ? alarmKey("odp", ODP_B2, "los") : null);
    expect(sim.roots()).toHaveLength(1);
  });

  it("mayoritas dying gasp di satu ODP = alarm 'pemadaman listrik area' (minor), bukan gangguan kabel", () => {
    const sim = new Sim();
    sim.setAll("A1-", "dying_gasp");
    sim.run(2);
    expect(sim.find("odp", ODP_A1, "los")).toBeUndefined();
    const a = sim.find("odp", ODP_A1, "dying_gasp")!;
    expect(a).toMatchObject({ severity: "minor", parentKey: null, affectedCount: 4 });
    expect(a.title).toMatch(/Pemadaman listrik area ODP/);
    expect(sim.all().filter((x) => x.parentKey === alarmKey("odp", ODP_A1, "dying_gasp"))).toHaveLength(4);
  });

  it("dying gasp satu rumah saja = alarm ONU info (listrik pelanggan), tidak ada alarm area", () => {
    const sim = new Sim();
    sim.set("A1-1", "dying_gasp");
    sim.run(2);
    expect(sim.find("subscription", sim.sub("A1-1"), "dying_gasp")).toMatchObject({ severity: "info", parentKey: null });
    expect(sim.all().filter((a) => a.scopeType === "odp")).toHaveLength(0);
  });

  it("dying gasp mayoritas di satu RK (dua ODP) = alarm listrik di RK, ODP menjadi anak", () => {
    const sim = new Sim();
    sim.setAll("A1-", "dying_gasp");
    sim.setAll("A2-", "dying_gasp");
    sim.run(2);
    const rk = sim.find("rk", RK_A, "dying_gasp")!;
    expect(rk).toMatchObject({ severity: "minor", parentKey: null });
    expect(sim.find("odp", ODP_A1, "dying_gasp")!.parentKey).toBe(alarmKey("rk", RK_A, "dying_gasp"));
    expect(sim.roots()).toHaveLength(1);
  });

  it("eskalasi RK: dua ODP LOS = satu alarm RK (kritis); ODP anak RK, ONU anak ODP", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.setAll("A2-", "los");
    sim.run(2);
    const rk = sim.find("rk", RK_A, "los")!;
    expect(rk).toMatchObject({ severity: "critical", affectedCount: 8, parentKey: null });
    expect(sim.find("odp", ODP_A1, "los")!.parentKey).toBe(alarmKey("rk", RK_A, "los"));
    expect(sim.find("odp", ODP_A2, "los")!.parentKey).toBe(alarmKey("rk", RK_A, "los"));
    const onu = sim.find("subscription", sim.sub("A2-3"), "los")!;
    expect(onu.parentKey).toBe(alarmKey("odp", ODP_A2, "los"));
    expect(sim.roots()).toHaveLength(1);
  });

  it("RK dengan satu ODP berpenghuni: hanya alarm ODP (tidak ada alarm RK ganda)", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    expect(sim.find("rk", RK_A, "los")).toBeUndefined();
    // ODP A2 sehat: RK A hanya 50% LOS
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
  });

  it("eskalasi PON: kedua RK putus = alarm PON; RK dan ODP menjadi anak", () => {
    const sim = new Sim();
    for (const p of ["A1-", "A2-", "B1-", "B2-", "B3-"]) sim.setAll(p, "los");
    sim.run(2);
    const pon = sim.find("pon", PON, "los")!;
    expect(pon).toMatchObject({ severity: "critical", affectedCount: 18, parentKey: null });
    expect(sim.find("rk", RK_A, "los")!.parentKey).toBe(alarmKey("pon", PON, "los"));
    expect(sim.find("rk", RK_B, "los")!.parentKey).toBe(alarmKey("pon", PON, "los"));
    expect(sim.find("odp", ODP_A1, "los")!.parentKey).toBe(alarmKey("rk", RK_A, "los"));
    expect(sim.roots()).toHaveLength(1);
  });

  it("satu RK putus (setengah PON): alarm RK, bukan alarm PON", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.setAll("A2-", "los");
    sim.run(3);
    expect(sim.find("pon", PON, "los")).toBeUndefined();
    expect(sim.find("rk", RK_A, "los")).toBeDefined();
  });

  it("OLT tidak terjangkau: satu alarm OLT, semua alarm di bawahnya menjadi anak dan tidak ada alarm ONU baru", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    expect(sim.roots()).toHaveLength(1); // alarm ODP A1
    // OLT mulai tidak menjawab SNMP; sampel ONU berhenti masuk
    sim.feed = false;
    const fail = (n: number) => {
      sim.devices = [{ scopeType: "olt", scopeId: OLT, name: "OLT-UJI", status: "error", at: new Date(sim.now.getTime() + 1000 * n), failures: n }];
    };
    fail(1);
    sim.tick();
    expect(sim.find("olt", OLT, "unreachable")).toBeUndefined();
    fail(2);
    sim.tick();
    const olt = sim.find("olt", OLT, "unreachable")!;
    expect(olt).toMatchObject({ severity: "critical", parentKey: null });
    expect(olt.title).toContain("OLT-UJI");
    expect(sim.roots().map((r) => r.type)).toEqual(["unreachable"]);
    // alarm ODP lama menjadi anak OLT
    expect(sim.find("odp", ODP_A1, "los")!.parentKey).toBe(alarmKey("olt", OLT, "unreachable"));
    // ONU lain yang LOS saat OLT mati tidak menjadi alarm
    sim.set("B1-1", "los");
    sim.feed = true;
    fail(3);
    sim.run(3);
    expect(sim.find("subscription", sim.sub("B1-1"), "los")).toBeUndefined();
    // Tidak ada alarm "data basi" untuk sesuatu yang sudah dijelaskan alarm OLT
    expect(sim.all().some((a) => a.type === "stale_data")).toBe(false);
  });

  it("OLT pulih: alarm OLT padam setelah sampel baik dan anak naik kembali menjadi akar", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    sim.feed = false;
    sim.devices = [{ scopeType: "olt", scopeId: OLT, name: "OLT-UJI", status: "error", at: new Date(sim.now.getTime() + 1000), failures: 2 }];
    sim.tick();
    sim.devices = [{ scopeType: "olt", scopeId: OLT, name: "OLT-UJI", status: "error", at: new Date(sim.now.getTime() + 2000), failures: 3 }];
    sim.tick();
    expect(sim.find("olt", OLT, "unreachable")).toBeDefined();
    sim.feed = true;
    const ok = () => (sim.devices = [{ scopeType: "olt", scopeId: OLT, name: "OLT-UJI", status: "ok", at: new Date(sim.now.getTime() + 1000), failures: 0 }]);
    ok();
    sim.tick();
    expect(sim.find("olt", OLT, "unreachable")).toBeDefined(); // butuh 2 sampel baik
    ok();
    sim.tick();
    expect(sim.find("olt", OLT, "unreachable")).toBeUndefined();
    sim.run(1);
    expect(sim.find("odp", ODP_A1, "los")!.parentKey).toBeNull();
  });

  it("router tidak terjangkau = alarm router (akar, kritis)", () => {
    const sim = new Sim();
    const R = id("f0000001", 1);
    sim.devices = [
      ...sim.devices,
      { scopeType: "router", scopeId: R, name: "RTR-UJI", status: "error", at: new Date(sim.now.getTime() + 1000), failures: 1 },
    ];
    sim.tick();
    sim.devices = [
      sim.devices[0]!,
      { scopeType: "router", scopeId: R, name: "RTR-UJI", status: "error", at: new Date(sim.now.getTime() + 2000), failures: 2 },
    ];
    sim.tick();
    const a = sim.find("router", R, "unreachable")!;
    expect(a).toMatchObject({ severity: "critical", parentKey: null });
    expect(a.title).toContain("RTR-UJI");
  });

  it("anak dilepas dari induk saat induk padam (re-parent)", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
    // 3 dari 4 pulih: 25% < 80%
    for (const l of ["A1-1", "A1-2", "A1-3"]) sim.set(l, "working");
    sim.tick();
    sim.tick(); // ONU yang pulih padam setelah 2 sampel baik; ODP padam setelah 2 siklus tidak memenuhi syarat
    sim.tick();
    expect(sim.find("odp", ODP_A1, "los")).toBeUndefined();
    const left = sim.find("subscription", sim.sub("A1-4"), "los")!;
    expect(left.parentKey).toBeNull();
    expect(sim.roots()).toHaveLength(1);
  });

  it("induk muncul belakangan: ONU yang sudah terbuka diangkat menjadi anak", () => {
    const sim = new Sim();
    sim.set("A1-1", "los");
    sim.set("A1-2", "los");
    sim.run(2);
    expect(sim.roots()).toHaveLength(2);
    sim.set("A1-3", "los");
    sim.set("A1-4", "los");
    sim.run(2);
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
    expect(sim.find("subscription", sim.sub("A1-1"), "los")!.parentKey).toBe(alarmKey("odp", ODP_A1, "los"));
    expect(sim.roots()).toHaveLength(1);
  });

  it("alarm ODP stabil: tidak muncul-hilang saat satu ONU kelip (hysteresis lewat clearCycles)", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    // satu ONU sempat pulih satu siklus (3/4 = 75% < 80%): ODP masih bertahan
    sim.set("A1-1", "working");
    sim.tick();
    sim.set("A1-1", "los");
    sim.tick();
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
  });

  it("perubahan jumlah terdampak memperbarui alarm yang sama (bukan alarm baru)", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    const before = sim.find("odp", ODP_A1, "los")!;
    sim.set("A1-4", "working");
    sim.run(1);
    const res = sim.tick();
    expect(res.plan.raise).toHaveLength(0);
    const after = sim.find("odp", ODP_A1, "los")!;
    expect(after.id).toBe(before.id);
  });
});

describe("data basi", () => {
  it("tanpa sampel baru: satu peringatan 'Data NOC basi' dan TIDAK ada alarm ONU/ODP", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los"); // data terakhir yang masuk bermasalah, lalu poller berhenti
    sim.tick();
    sim.feed = false;
    sim.tick(10);
    sim.tick(10);
    sim.tick(10);
    const all = sim.all();
    expect(all.filter((a) => a.scopeType !== "system")).toHaveLength(0);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ scopeType: "system", scopeId: SYSTEM_SCOPE_ID, type: "stale_data", severity: "minor" });
  });

  it("alarm yang sudah terbuka tidak dipadamkan oleh data basi; peringatan padam setelah data kembali", () => {
    const sim = new Sim();
    sim.setAll("A1-", "los");
    sim.run(2);
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
    sim.feed = false;
    sim.tick(10);
    sim.tick(10);
    sim.tick(10);
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
    expect(sim.all().some((a) => a.type === "stale_data")).toBe(true);
    sim.feed = true;
    sim.run(3);
    expect(sim.all().some((a) => a.type === "stale_data")).toBe(false);
    expect(sim.find("odp", ODP_A1, "los")).toBeDefined();
  });

  it("tanpa ONU aktif tidak ada peringatan basi", () => {
    const sim = new Sim();
    sim.feed = false;
    const empty = buildTopologyIndex({ ...sim.data, onus: [] });
    const out = evaluateAlarms({
      now: sim.now,
      settings: sim.settings,
      thresholds: DEFAULT_OPTICAL_THRESHOLDS,
      freshness: alarmFreshness(DEFAULT_NOC_SETTINGS),
      topology: empty,
      onus: [],
      devices: [],
      conditions: [],
      openAlarms: [],
    });
    expect(out.desired).toHaveLength(0);
  });
});

describe("restart & hitungan debounce tersimpan", () => {
  it("setelah 'restart' (hitungan dimuat dari penyimpanan) siklus berikutnya melanjutkan, tidak mengulang", () => {
    const a = new Sim();
    a.set("B1-1", "los");
    a.tick();
    // proses baru: Sim baru dengan penyimpanan yang sama
    const b = new Sim();
    b.conditions = new Map(a.conditions);
    b.open = new Map(a.open);
    b.now = a.now;
    b.set("B1-1", "los");
    b.tick();
    expect(b.find("subscription", b.sub("B1-1"), "los")).toBeDefined();
  });

  it("alarm terbuka tanpa baris hitungan (tabel dikosongkan) tetap bisa padam normal", () => {
    const sim = new Sim();
    sim.set("B1-1", "los");
    sim.run(2);
    sim.conditions.clear();
    sim.set("B1-1", "working");
    sim.tick();
    expect(sim.all()).toHaveLength(1);
    sim.tick();
    expect(sim.all()).toHaveLength(0);
  });

  it("alarm ONU untuk layanan yang tidak aktif lagi dipadamkan", () => {
    const sim = new Sim();
    sim.set("B1-1", "los");
    sim.run(2);
    expect(sim.all()).toHaveLength(1);
    const removed = sim.sub("B1-1");
    const data = { ...sim.data, onus: sim.data.onus.filter((o) => o.subscriptionId !== removed) };
    const out = evaluateAlarms({
      now: new Date(sim.now.getTime() + 60_000),
      settings: sim.settings,
      thresholds: DEFAULT_OPTICAL_THRESHOLDS,
      freshness: alarmFreshness(DEFAULT_NOC_SETTINGS),
      topology: buildTopologyIndex(data),
      onus: [],
      devices: [],
      conditions: [...sim.conditions.values()],
      openAlarms: sim.all(),
    });
    const plan = planAlarmChanges(out.desired, sim.all());
    expect(plan.clear).toHaveLength(1);
  });
});

describe("rencana perubahan", () => {
  const d = (over: Partial<DesiredAlarm> = {}): DesiredAlarm => ({
    key: "odp:x:los",
    scopeType: "odp",
    scopeId: "x",
    type: "los",
    severity: "major",
    title: "t",
    detail: null,
    affectedCount: 3,
    parentKey: null,
    ...over,
  });
  const open = (over: Partial<OpenAlarmState> = {}): OpenAlarmState => ({ id: "1", scopeType: "odp", scopeId: "x", type: "los", severity: "major", title: "t", detail: null, affectedCount: 3, parentKey: null, ...over });

  it("raise, clear, update", () => {
    expect(planAlarmChanges([d()], [])).toMatchObject({ raise: [{ key: "odp:x:los" }], clear: [], update: [] });
    expect(planAlarmChanges([], [open()]).clear).toHaveLength(1);
    expect(planAlarmChanges([d()], [open()])).toMatchObject({ raise: [], clear: [], update: [] });
    expect(planAlarmChanges([d({ affectedCount: 4 })], [open()]).update).toHaveLength(1);
    expect(planAlarmChanges([d({ parentKey: "rk:y:los" })], [open()]).update).toHaveLength(1);
  });
});

describe("tiket otomatis, pemeliharaan, pesan", () => {
  const now = new Date("2026-12-15T03:10:00Z");
  const settings = DEFAULT_ALARM_SETTINGS;
  const cand = { scopeType: "odp" as const, startedAt: new Date("2026-12-15T03:00:00Z"), parentAlarmId: null, ticketId: null, clearedAt: null };

  it("tiket hanya untuk alarm akar di lingkup terpilih yang lewat jeda, belum bertiket, tidak dipelihara", () => {
    expect(autoTicketDue(cand, settings, now, false)).toBe(true);
    expect(autoTicketDue({ ...cand, startedAt: new Date("2026-12-15T03:06:00Z") }, settings, now, false)).toBe(false);
    expect(autoTicketDue({ ...cand, startedAt: new Date("2026-12-15T03:05:00Z") }, settings, now, false)).toBe(true);
    expect(autoTicketDue({ ...cand, scopeType: "subscription" }, settings, now, false)).toBe(false);
    expect(autoTicketDue({ ...cand, scopeType: "router" }, settings, now, false)).toBe(false);
    expect(autoTicketDue({ ...cand, parentAlarmId: "p" }, settings, now, false)).toBe(false);
    expect(autoTicketDue({ ...cand, ticketId: "t" }, settings, now, false)).toBe(false);
    expect(autoTicketDue({ ...cand, clearedAt: now }, settings, now, false)).toBe(false);
    expect(autoTicketDue(cand, settings, now, true)).toBe(false);
    expect(autoTicketDue({ ...cand, scopeType: "router" }, { ...settings, autoTicketScopes: ["router"] }, now, false)).toBe(true);
  });

  it("jendela pemeliharaan berlaku untuk lingkup sendiri dan leluhur, sesuai waktu, bukan yang dibatalkan", () => {
    const w = { scopeType: "rk" as const, scopeId: "rk1", startsAt: new Date("2026-12-15T02:00:00Z"), endsAt: new Date("2026-12-15T04:00:00Z") };
    const chain = [{ scopeType: "odp" as const, scopeId: "o1" }, { scopeType: "rk" as const, scopeId: "rk1" }];
    expect(activeMaintenance([w], chain, now)).toBe(w);
    expect(activeMaintenance([w], [{ scopeType: "odp", scopeId: "o1" }], now)).toBeUndefined();
    expect(activeMaintenance([w], chain, new Date("2026-12-15T04:00:00Z"))).toBeUndefined();
    expect(activeMaintenance([w], chain, new Date("2026-12-15T01:59:00Z"))).toBeUndefined();
    expect(activeMaintenance([{ ...w, cancelledAt: now }], chain, now)).toBeUndefined();
  });

  it("durasi diformat dalam bahasa Indonesia", () => {
    expect(formatAlarmDuration(40_000)).toBe("40 detik");
    expect(formatAlarmDuration(25 * 60_000)).toBe("25 menit");
    expect(formatAlarmDuration(85 * 60_000)).toBe("1 jam 25 menit");
    expect(formatAlarmDuration(2 * 3_600_000)).toBe("2 jam");
    expect(formatAlarmDuration(27 * 3_600_000)).toBe("1 hari 3 jam");
  });

  it("teks tiket memuat kode lingkup & jumlah terdampak tanpa data pribadi", () => {
    const t = alarmTicketTexts({ scopeType: "odp", title: "ODP X terputus", detail: "4 dari 4 ONU LOS", affectedCount: 4, startedAt: now }, "TSTM 1.1.1.1.1", "15 Des 2026 10:10 WIB");
    expect(t.subject).toBe("[Alarm] ODP X terputus");
    expect(t.description).toContain("ODP TSTM 1.1.1.1.1");
    expect(t.description).toContain("Pelanggan terdampak : 4");
  });

  it("variabel pesan: satu alarm, ringkasan banyak alarm, pulih", () => {
    const a = { title: "ODP X terputus", severity: "major" as const, scopeType: "odp" as const, scopeLabel: "X", affectedCount: 4, startedAt: now, detail: null };
    expect(alarmMessageVariables(a)).toMatchObject({ judul_alarm: "ODP X terputus", severity: "Mayor", lokasi: "ODP X", jumlah_terdampak: "4" });
    expect(alarmMessageVariables({ ...a, scopeType: "router" }).jumlah_terdampak).toBe("tidak diketahui");
    const many = Array.from({ length: 12 }, (_, i) => ({ ...a, title: `ODP ${i} terputus`, severity: i === 3 ? ("critical" as const) : ("minor" as const) }));
    const digest = alarmDigestVariables(many);
    expect(digest.judul_alarm).toBe("12 alarm baru terdeteksi");
    expect(digest.severity).toBe("Kritis");
    expect(digest.jumlah_terdampak).toBe("48");
    expect(digest.detail.split("\n")).toHaveLength(11);
    expect(digest.detail).toContain("dan 2 alarm lain");
    const cleared = { title: a.title, scopeType: a.scopeType, scopeLabel: a.scopeLabel, affectedCount: 4, startedAt: now, clearedAt: new Date(now.getTime() + 85 * 60_000) };
    expect(alarmRecoveryVariables([cleared])).toMatchObject({ judul_alarm: "ODP X terputus", durasi: "1 jam 25 menit" });
    expect(alarmRecoveryVariables([cleared, cleared]).judul_alarm).toBe("2 alarm sudah pulih");
  });

  it("skema pengaturan: bawaan valid, batas ditolak", () => {
    expect(alarmSettingsSchema.safeParse(DEFAULT_ALARM_SETTINGS).success).toBe(true);
    expect(alarmSettingsSchema.safeParse({ ...DEFAULT_ALARM_SETTINGS, correlationPercent: 40 }).success).toBe(false);
    expect(alarmSettingsSchema.safeParse({ ...DEFAULT_ALARM_SETTINGS, minOnus: 1 }).success).toBe(false);
    expect(alarmSettingsSchema.safeParse({ ...DEFAULT_ALARM_SETTINGS, autoTicketScopes: ["system"] }).success).toBe(false);
    expect(DEFAULT_ALARM_SETTINGS).toMatchObject({ debounceCycles: 2, clearCycles: 2, correlationPercent: 80, minOnus: 2, autoTicketDelayMinutes: 5, autoTicketScopes: ["odp", "rk", "pon", "olt"] });
  });
});
