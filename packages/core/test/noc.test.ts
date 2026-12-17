import { describe, expect, it } from "vitest";
import {
  DEFAULT_NOC_SETTINGS,
  LIVE_CHART_LIMITS,
  LIVE_TRAFFIC_MAX_DURATION_MS,
  LIVE_TRAFFIC_MAX_STREAMS_PER_USER,
  LIVE_TRAFFIC_MAX_STREAMS_TOTAL,
  NOC_SETTING_LIMITS,
  ONU_STATE_LABELS,
  ONU_STATES,
  counterRate,
  deviceBackoffMs,
  isOnuState,
  nocKeys,
  opticalResolution,
  pppoeUsernameFromInterface,
  trafficResolution,
  type CounterSample,
} from "../src";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("pengaturan NOC", () => {
  it("bawaan nonaktif dan berada di dalam batas", () => {
    expect(DEFAULT_NOC_SETTINGS.enabled).toBe(false);
    for (const [key, [min, max]] of Object.entries(NOC_SETTING_LIMITS)) {
      const value = DEFAULT_NOC_SETTINGS[key as keyof typeof NOC_SETTING_LIMITS];
      expect(value, key).toBeGreaterThanOrEqual(min);
      expect(value, key).toBeLessThanOrEqual(max);
    }
  });

  it("batas grafik live: bawaan = konstanta lama dan berada di dalam rentang (#103)", () => {
    expect(DEFAULT_NOC_SETTINGS.liveCharts).toEqual({
      perUser: LIVE_TRAFFIC_MAX_STREAMS_PER_USER,
      total: LIVE_TRAFFIC_MAX_STREAMS_TOTAL,
      durationMinutes: LIVE_TRAFFIC_MAX_DURATION_MS / 60_000,
    });
    expect(LIVE_CHART_LIMITS).toEqual({ perUser: [1, 10], total: [5, 100], durationMinutes: [1, 30] });
    for (const [key, [min, max]] of Object.entries(LIVE_CHART_LIMITS)) {
      const value = DEFAULT_NOC_SETTINGS.liveCharts[key as keyof typeof LIVE_CHART_LIMITS];
      expect(value, key).toBeGreaterThanOrEqual(min);
      expect(value, key).toBeLessThanOrEqual(max);
    }
  });

  it("kunci Valkey berprefix", () => {
    const k = nocKeys();
    expect(k.health("olt", "a1")).toBe("noc:health:olt:a1");
    expect(k.status("router", "b2")).toBe("noc:status:router:b2");
    expect(k.poller).toBe("noc:poller");
    expect(nocKeys("noc-uji").counters("r1")).toBe("noc-uji:counters:r1");
  });

  it("status ONU punya label Indonesia", () => {
    for (const s of ONU_STATES) expect(ONU_STATE_LABELS[s]).toBeTruthy();
    expect(isOnuState("los")).toBe(true);
    expect(isOnuState("LOS")).toBe(false);
    expect(isOnuState(1)).toBe(false);
  });
});

describe("laju traffic dari counter byte", () => {
  const base: CounterSample = { sessionId: "*1A", rxBytes: 1_000_000, txBytes: 5_000_000, at: 1_000_000 };
  const later = (patch: Partial<CounterSample>): CounterSample => ({ ...base, ...patch });

  it("bps = selisih byte * 8 / detik", () => {
    // 300 detik: rx +3.750.000 byte = 100.000 bps, tx +37.500.000 byte = 1.000.000 bps
    const r = counterRate(base, later({ rxBytes: 4_750_000, txBytes: 42_500_000, at: base.at + 300_000 }), HOUR);
    expect(r).toEqual({ ok: true, rxBps: 100_000, txBps: 1_000_000 });
  });

  it("counter tidak berubah -> 0 bps", () => {
    expect(counterRate(base, later({ at: base.at + 60_000 }), HOUR)).toEqual({ ok: true, rxBps: 0, txBps: 0 });
  });

  it("tanpa bacaan sebelumnya / sesi baru -> null (patokan baru)", () => {
    expect(counterRate(undefined, base, HOUR)).toMatchObject({ ok: false, rxBps: null, txBps: null, reason: "no_previous" });
    expect(counterRate(base, later({ sessionId: "*2B", rxBytes: 9e9, at: base.at + 60_000 }), HOUR)).toMatchObject({
      ok: false,
      reason: "new_session",
    });
  });

  it("counter turun (reboot / reset) -> null", () => {
    const r = counterRate(base, later({ rxBytes: 10, txBytes: 6_000_000, at: base.at + 60_000 }), HOUR);
    expect(r).toMatchObject({ ok: false, reason: "counter_reset" });
    expect(counterRate(base, later({ txBytes: 1, at: base.at + 60_000 }), HOUR)).toMatchObject({ reason: "counter_reset" });
  });

  it("selang waktu nol/negatif atau terlalu lama -> null", () => {
    expect(counterRate(base, later({ rxBytes: 2e6 }), HOUR)).toMatchObject({ reason: "no_elapsed" });
    expect(counterRate(base, later({ at: base.at - 1 }), HOUR)).toMatchObject({ reason: "no_elapsed" });
    expect(counterRate(base, later({ rxBytes: 2e6, at: base.at + HOUR + 1 }), HOUR)).toMatchObject({ reason: "stale" });
  });

  it("nama interface PPPoE -> username", () => {
    expect(pppoeUsernameFromInterface("<pppoe-PLG001>")).toBe("PLG001");
    expect(pppoeUsernameFromInterface("<pppoe-uji.contoh@omvi>")).toBe("uji.contoh@omvi");
    expect(pppoeUsernameFromInterface("ether1")).toBeNull();
    expect(pppoeUsernameFromInterface("<pppoe->")).toBeNull();
  });
});

describe("backoff perangkat", () => {
  it("berlipat dua dari 30 detik, maksimal 30 menit", () => {
    expect(deviceBackoffMs(0)).toBe(0);
    expect(deviceBackoffMs(1)).toBe(30_000);
    expect(deviceBackoffMs(2)).toBe(60_000);
    expect(deviceBackoffMs(4)).toBe(240_000);
    expect(deviceBackoffMs(7)).toBe(30 * 60_000);
    expect(deviceBackoffMs(1000)).toBe(30 * 60_000);
    expect(deviceBackoffMs(3, 1000, 5000)).toBe(4000);
    expect(deviceBackoffMs(Number.NaN)).toBe(0);
  });
});

describe("resolusi data grafik", () => {
  it("redaman: mentah <= 2 hari, lalu 1 jam / 6 jam / 1 hari", () => {
    expect(opticalResolution(0, 2 * DAY)).toBe("raw");
    expect(opticalResolution(0, 2 * DAY + 1)).toBe("1h");
    expect(opticalResolution(0, 14 * DAY)).toBe("1h");
    expect(opticalResolution(0, 30 * DAY)).toBe("6h");
    expect(opticalResolution(0, 180 * DAY)).toBe("1d");
  });

  it("traffic: mentah <= 2 hari, selebihnya agregat per jam", () => {
    expect(trafficResolution(0, DAY)).toBe("raw");
    expect(trafficResolution(0, 2 * DAY)).toBe("raw");
    expect(trafficResolution(0, 3 * DAY)).toBe("1h");
  });
});

describe("traffic live (pesan Valkey)", () => {
  it("kunci channel memakai prefix", async () => {
    const { nocKeys } = await import("../src/noc");
    expect(nocKeys("x").liveRequest).toBe("x:live:request");
    expect(nocKeys("x").liveSample("abc")).toBe("x:live:sample:abc");
  });
  it("parseLiveTrafficRequest menolak data buruk", async () => {
    const { parseLiveTrafficRequest } = await import("../src/noc");
    expect(parseLiveTrafficRequest("bukan json")).toBeNull();
    expect(parseLiveTrafficRequest('{"subscriptionId":"abc"}')).toBeNull();
    expect(parseLiveTrafficRequest('{"subscriptionId":"11111111-1111-4111-8111-111111111111"}')).toEqual({
      subscriptionId: "11111111-1111-4111-8111-111111111111",
    });
  });
  it("parseLiveTrafficSample menormalkan nilai", async () => {
    const { parseLiveTrafficSample } = await import("../src/noc");
    expect(parseLiveTrafficSample("[]")).toBeNull();
    expect(parseLiveTrafficSample('{"subscriptionId":"s","at":"2026-12-01T00:00:00Z","rxBps":-5,"txBps":10,"online":true}')).toEqual({
      subscriptionId: "s",
      at: "2026-12-01T00:00:00Z",
      rxBps: null,
      txBps: 10,
      online: true,
      ipAddress: null,
    });
  });
});
