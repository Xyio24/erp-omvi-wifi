/** Penyusunan baris traffic_samples dari beberapa router (murni, tanpa database/jaringan). */
import { describe, expect, it } from "vitest";
import type { RouterReading } from "../src/router";
import { buildTrafficRows, type CounterState, type TrafficSubscription } from "../src/traffic";

const T0 = Date.parse("2026-12-14T03:00:00Z");
const subs: TrafficSubscription[] = [
  { id: "sub-a", pppoeUsername: "uji-a", status: "active" },
  { id: "sub-b", pppoeUsername: "uji-b", status: "isolated" },
  { id: "sub-c", pppoeUsername: "uji-c", status: "active" },
  { id: "sub-d", pppoeUsername: "uji-d", status: "pending_install" },
  { id: "sub-e", pppoeUsername: "uji-e", status: "suspended" },
];

function reading(at: number, sessions: Array<[user: string, sessionId: string, rx: number, tx: number]>): RouterReading {
  return {
    at,
    sessions: sessions.map(([username, sessionId]) => ({ username, sessionId, address: `192.0.2.${sessionId.length + 10}`, uptimeSeconds: 60 })),
    counters: new Map(sessions.map(([u, , rxBytes, txBytes]) => [u, { rxBytes, txBytes }])),
    health: { at: new Date(at).toISOString(), uptimeSeconds: 1, description: null, version: null, cpuLoad: null, freeMemory: null, totalMemory: null, boardName: null },
  };
}

describe("baris traffic", () => {
  it("online/offline, bps download/upload dari sisi pelanggan, sesi tak dikenal", () => {
    const counters: CounterState = new Map();
    const last = new Map<string, string>();
    const first = buildTrafficRows({
      now: new Date(T0),
      subscriptions: subs,
      outcomes: [{ routerId: "r1", reading: reading(T0, [["uji-a", "*1", 1000, 2000], ["uji-e", "*2", 0, 0], ["asing", "*3", 0, 0]]) }],
      counters,
      lastRouterByUser: last,
      maxGapMs: 3_600_000,
    });
    // a online (belum ada patokan -> null), e online walau ditangguhkan, b & c offline, d (belum pasang) tidak dicatat
    expect(first.rows.map((r) => [r.subscriptionId, r.online, r.rxBps, r.txBps])).toEqual([
      ["sub-a", true, null, null],
      ["sub-e", true, null, null],
      ["sub-b", false, null, null],
      ["sub-c", false, null, null],
    ]);
    expect(first.stats).toMatchObject({ online: 2, offline: 2, unknownSessions: 1, newSessions: 2, rates: 0 });
    expect(first.unknownSample).toEqual(["asing"]);

    // 300 detik kemudian: router rx +375.000 byte (upload 10 kbps), tx +3.750.000 byte (download 100 kbps)
    const second = buildTrafficRows({
      now: new Date(T0 + 300_000),
      subscriptions: subs,
      outcomes: [{ routerId: "r1", reading: reading(T0 + 300_000, [["uji-a", "*1", 376_000, 3_752_000]]) }],
      counters,
      lastRouterByUser: last,
      maxGapMs: 3_600_000,
    });
    const a = second.rows.find((r) => r.subscriptionId === "sub-a")!;
    expect(a).toMatchObject({ online: true, rxBps: 100_000, txBps: 10_000 });
    expect(second.stats.rates).toBe(1);
    // e sudah offline: ditangguhkan tidak dicatat offline
    expect(second.rows.some((r) => r.subscriptionId === "sub-e")).toBe(false);
  });

  it("counter turun & sesi baru -> bps null", () => {
    const counters: CounterState = new Map([["r1", new Map([["uji-a", { sessionId: "*1", rxBytes: 5000, txBytes: 5000, at: T0 }], ["uji-b", { sessionId: "*2", rxBytes: 1, txBytes: 1, at: T0 }]])]]);
    const r = buildTrafficRows({
      now: new Date(T0 + 60_000),
      subscriptions: subs,
      outcomes: [{ routerId: "r1", reading: reading(T0 + 60_000, [["uji-a", "*1", 10, 10], ["uji-b", "*9", 9e6, 9e6]]) }],
      counters,
      lastRouterByUser: new Map(),
      maxGapMs: 3_600_000,
    });
    expect(r.rows.filter((x) => x.online).map((x) => [x.subscriptionId, x.rxBps, x.txBps])).toEqual([
      ["sub-a", null, null],
      ["sub-b", null, null],
    ]);
    expect(r.stats).toMatchObject({ counterResets: 1, newSessions: 1 });
    // Patokan baru tersimpan
    expect(counters.get("r1")!.get("uji-a")).toMatchObject({ rxBytes: 10, at: T0 + 60_000 });
  });

  it("router gagal: layanan yang terakhir terlihat di router itu / belum pernah terlihat tidak dicatat offline", () => {
    const last = new Map([
      ["uji-b", "r2"],
      ["uji-c", "r1"],
    ]);
    const r = buildTrafficRows({
      now: new Date(T0),
      subscriptions: subs,
      outcomes: [
        { routerId: "r1", reading: reading(T0, [["uji-a", "*1", 0, 0]]) },
        { routerId: "r2", reading: null },
      ],
      counters: new Map(),
      lastRouterByUser: last,
      maxGapMs: 3_600_000,
    });
    // a online di r1; c terakhir di r1 (berhasil) -> offline; b terakhir di r2 (gagal) -> tidak pasti
    expect(r.rows.map((x) => [x.subscriptionId, x.online])).toEqual([
      ["sub-a", true],
      ["sub-c", false],
    ]);
    expect(r.stats.uncertain).toBe(1);
    expect(last.get("uji-a")).toBe("r1");
  });

  it("username online di dua router dicatat sekali", () => {
    const r = buildTrafficRows({
      now: new Date(T0),
      subscriptions: subs,
      outcomes: [
        { routerId: "r1", reading: reading(T0, [["uji-a", "*1", 0, 0]]) },
        { routerId: "r2", reading: reading(T0, [["uji-a", "*7", 0, 0]]) },
      ],
      counters: new Map(),
      lastRouterByUser: new Map(),
      maxGapMs: 3_600_000,
    });
    expect(r.rows.filter((x) => x.subscriptionId === "sub-a")).toHaveLength(1);
    expect(r.stats.duplicateSessions).toBe(1);
  });

  it("setelah restart (lastRouterByUser kosong): patokan counter router gagal menentukan yang tidak pasti", () => {
    const snap = (u: string) => ({ sessionId: "*1", rxBytes: 1, txBytes: 1, at: T0 - 60_000, u });
    // r2 gagal; patokan tersimpan: uji-b terakhir di r2. uji-c tidak ada di patokan router mana pun.
    const counters: CounterState = new Map([
      ["r1", new Map([["uji-a", snap("a")]])],
      ["r2", new Map([["uji-b", snap("b")]])],
    ]);
    const r = buildTrafficRows({
      now: new Date(T0),
      subscriptions: subs,
      outcomes: [
        { routerId: "r1", reading: reading(T0, [["uji-a", "*1", 0, 0]]) },
        { routerId: "r2", reading: null },
      ],
      counters,
      lastRouterByUser: new Map(),
      maxGapMs: 3_600_000,
    });
    expect(r.rows.map((x) => [x.subscriptionId, x.online])).toEqual([
      ["sub-a", true],
      ["sub-c", false],
    ]);
    expect(r.stats.uncertain).toBe(1);
  });

  it("setelah restart: router gagal tanpa patokan sama sekali tetap membuat layanan tidak pasti", () => {
    const r = buildTrafficRows({
      now: new Date(T0),
      subscriptions: subs,
      outcomes: [
        { routerId: "r1", reading: reading(T0, [["uji-a", "*1", 0, 0]]) },
        { routerId: "r2", reading: null },
      ],
      counters: new Map(),
      lastRouterByUser: new Map(),
      maxGapMs: 3_600_000,
    });
    expect(r.rows.map((x) => [x.subscriptionId, x.online])).toEqual([["sub-a", true]]);
    expect(r.stats.uncertain).toBe(2);
  });
});
