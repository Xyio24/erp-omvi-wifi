import { describe, expect, it } from "vitest";
import { assessOnuOptical, classifyRx, DEFAULT_OPTICAL_THRESHOLDS as T } from "../src/optical";

describe("classifyRx", () => {
  it("nilai di batas ambang masih wajar", () => {
    expect(classifyRx(-25, T)).toBe("ok");
    expect(classifyRx(-8, T)).toBe("ok");
    expect(classifyRx(-20, T)).toBe("ok");
  });
  it("di bawah peringatan = warning, di bawah kritis = critical", () => {
    expect(classifyRx(-25.01, T)).toBe("warning");
    expect(classifyRx(-26.9, T)).toBe("warning");
    expect(classifyRx(-27, T)).toBe("warning");
    expect(classifyRx(-27.01, T)).toBe("critical");
  });
  it("terlalu kuat = high", () => {
    expect(classifyRx(-7.99, T)).toBe("high");
  });
  it("nilai bukan angka dianggap ok", () => {
    expect(classifyRx(Number.NaN, T)).toBe("ok");
  });
});

describe("assessOnuOptical", () => {
  it("tanpa pembacaan = ok", () => {
    expect(assessOnuOptical(null, -20, T)).toEqual({ level: "ok", reasons: [], dropDb: null });
  });
  it("penurunan tepat 2 dB bukan masalah, lebih dari 2 dB masalah", () => {
    expect(assessOnuOptical(-22, -20, T)).toEqual({ level: "ok", reasons: [], dropDb: 2 });
    const a = assessOnuOptical(-22.01, -20, T);
    expect(a.level).toBe("warning");
    expect(a.reasons).toEqual(["baseline_drop"]);
    expect(a.dropDb).toBe(2.01);
  });
  it("melewati ambang mutlak dan turun dari baseline: alasan ganda, tingkat tertinggi", () => {
    const a = assessOnuOptical(-28, -21, T);
    expect(a.level).toBe("critical");
    expect(a.reasons).toEqual(["rx_critical", "baseline_drop"]);
    expect(a.dropDb).toBe(7);
  });
  it("tanpa baseline hanya ambang mutlak", () => {
    expect(assessOnuOptical(-26, null, T)).toEqual({ level: "warning", reasons: ["rx_warning"], dropDb: null });
  });
  it("baseline lebih lemah dari sekarang (membaik) tidak dihitung masalah", () => {
    expect(assessOnuOptical(-18, -22, T)).toEqual({ level: "ok", reasons: [], dropDb: -4 });
  });
  it("terlalu kuat", () => {
    expect(assessOnuOptical(-5, null, T).reasons).toEqual(["rx_high"]);
  });
  it("ambang kustom", () => {
    const custom = { rxWarnDbm: -22, rxCritDbm: -24, rxHighDbm: -10, baselineDropDb: 1 };
    expect(assessOnuOptical(-23, null, custom).level).toBe("warning");
    expect(assessOnuOptical(-21.5, -20, custom).reasons).toEqual(["baseline_drop"]);
  });
});
