import { describe, expect, it } from "vitest";
import { behaviorKind, hashKey, odpOutageActive, snmpPhase, subscriberState, toRaw } from "../src/behavior";

const keys = Array.from({ length: 2000 }, (_, i) => `stg-${String(i).padStart(4, "0")}`);

describe("perilaku pelanggan sintetis", () => {
  it("hash stabil dan sebaran jenis mendekati rancangan", () => {
    expect(hashKey("stg-0001")).toBe(hashKey("stg-0001"));
    const count = (k: string) => keys.filter((key) => behaviorKind(key) === k).length / keys.length;
    expect(count("stable")).toBeGreaterThan(0.72);
    expect(count("stable")).toBeLessThan(0.88);
    expect(count("flapping")).toBeGreaterThan(0.02);
    expect(count("los")).toBeGreaterThan(0.005);
  });

  it("deterministik: waktu dan kunci yang sama memberi keadaan yang sama", () => {
    const now = new Date("2027-01-02T05:00:00Z");
    expect(subscriberState("stg-0042", now)).toEqual(subscriberState("stg-0042", now));
  });

  it("PPPoE hanya online bila ONU working dan secret tidak dinonaktifkan", () => {
    const now = new Date("2027-01-02T05:00:00Z");
    for (const key of keys.slice(0, 300)) {
      const s = subscriberState(key, now);
      if (s.phase !== "working") {
        expect(s.pppoeOnline).toBe(false);
        expect(s.onuRxDbm).toBeNull();
        expect(s.rxBps).toBe(0);
      }
      expect(subscriberState(key, now, { adminDisabled: true }).pppoeOnline).toBe(false);
    }
  });

  it("redaman sesuai jenis", () => {
    const now = new Date("2027-01-02T05:00:00Z");
    for (const key of keys) {
      const s = subscriberState(key, now);
      if (s.kind === "weak") expect(s.onuRxDbm!).toBeLessThan(-25);
      if (s.kind === "critical") expect(s.onuRxDbm!).toBeLessThan(-28);
      if (s.kind === "stable") expect(s.onuRxDbm!).toBeGreaterThan(-23.1);
    }
  });

  it("putus-sambung benar-benar berganti dalam sehari", () => {
    const key = keys.find((k) => behaviorKind(k) === "flapping")!;
    const start = new Date("2027-01-02T00:00:00Z").getTime();
    let transitions = 0;
    let prev: boolean | null = null;
    for (let m = 0; m < 24 * 60; m += 5) {
      const on = subscriberState(key, new Date(start + m * 60_000)).pppoeOnline;
      if (prev !== null && on !== prev) transitions++;
      prev = on;
    }
    expect(transitions).toBeGreaterThan(50);
  });

  it("ODP gangguan padam 15 menit pertama tiap 3 jam WIB", () => {
    // 03.05 WIB = 20.05 UTC hari sebelumnya
    expect(odpOutageActive("STGA 1.1.1.1.8", new Date("2027-01-01T20:05:00Z"))).toBe(true);
    expect(odpOutageActive("STGA 1.1.1.1.8", new Date("2027-01-01T20:20:00Z"))).toBe(false);
    expect(odpOutageActive("STGA 1.1.1.1.7", new Date("2027-01-01T20:05:00Z"))).toBe(false);
    const stableKey = keys.find((k) => behaviorKind(k) === "stable")!;
    expect(subscriberState(stableKey, new Date("2027-01-01T20:05:00Z"), { odpCode: "STGA 1.1.1.1.8" }).phase).toBe("los");
  });

  it("konversi mentah SNMP mengikuti rumus profil ZTE", () => {
    // Rx ONU: dBm = mentah * 0.002 - 30
    expect(toRaw(-20, 0.002, -30, 65535)).toBe(5000);
    expect(toRaw(null, 0.002, -30, 65535)).toBe(65535);
    expect(snmpPhase("working")).toBe(4);
    expect(snmpPhase("los")).toBe(2);
  });
});
