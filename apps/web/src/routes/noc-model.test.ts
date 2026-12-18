import { describe, expect, it } from "vitest";
import type { OpticalHistory } from "../lib/types";
import {
  formatCountdown,
  isStale,
  maxMinutesFrom,
  ONU_STATE_STATUS,
  onuStateShares,
  onuStateSummary,
  OPTICAL_LEVEL_STATUS,
  opticalBandLabels,
  opticalOption,
  opticalTable,
  stateSegments,
  timelineShares,
  timelineSummary,
  trafficOption,
} from "./noc-model";

const T0 = Date.UTC(2026, 11, 18, 0, 0, 0);
const iso = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

const optical = (over: Partial<OpticalHistory> = {}): OpticalHistory =>
  ({
    resolution: "raw",
    from: iso(0),
    to: iso(60),
    thresholds: { rxWarnDbm: -25, rxCritDbm: -27, rxHighDbm: -8, baselineDropDb: 3 },
    baselineOnuRxDbm: -20.5,
    points: [
      { time: iso(10), onuRxDbm: -21, onuTxDbm: 2.1, oltRxDbm: -22 },
      { time: iso(20), onuRxDbm: -28, onuTxDbm: null, oltRxDbm: -23 },
    ],
    ...over,
  }) as OpticalHistory;

describe("status ONU dan level redaman", () => {
  it("label dari @omvi/core, keluarga dari sistem status (bukan ungu/biru)", () => {
    expect(ONU_STATE_STATUS.working).toMatchObject({ label: "Online", family: "success" });
    expect(ONU_STATE_STATUS.los).toMatchObject({ label: "LOS (putus optik)", family: "danger" });
    expect(ONU_STATE_STATUS.dying_gasp.family).toBe("warning");
    expect(ONU_STATE_STATUS.auth_failed.family).toBe("danger");
    expect(ONU_STATE_STATUS.sync_mib).toMatchObject({ family: "neutral", glyph: "clock" });
    for (const meta of Object.values(ONU_STATE_STATUS)) expect(meta.family).not.toBe("info");
  });

  it("terlalu kuat adalah peringatan, kritis bahaya", () => {
    expect(OPTICAL_LEVEL_STATUS.high).toEqual({ label: "Terlalu kuat", family: "warning" });
    expect(OPTICAL_LEVEL_STATUS.critical.family).toBe("danger");
  });
});

describe("batang status ONU", () => {
  it("Online dulu lalu gangguan, status 0 tidak ikut, persen dibulatkan satu desimal", () => {
    const shares = onuStateShares({ working: 110, los: 9, offline: 1, dying_gasp: 0 }, 120);
    expect(shares.map((s) => s.state)).toEqual(["working", "los", "offline"]);
    expect(shares[0]).toMatchObject({ count: 110, percent: 91.7 });
    expect(shares.reduce((s, x) => s + x.fraction, 0)).toBeCloseTo(1);
  });

  it("ringkasan untuk pembaca layar menyebut setiap status dan jumlahnya", () => {
    const shares = onuStateShares({ working: 3, los: 1 }, 4);
    expect(onuStateSummary(shares, 4)).toBe("4 ONU: Online 3 (75%), LOS (putus optik) 1 (25%).");
    expect(onuStateSummary([], 0)).toBe("Belum ada data status ONU.");
    expect(onuStateShares({ working: 1 }, 0)).toEqual([]);
  });
});

describe("data basi", () => {
  const base = { updatedAt: 1_000_000, intervalMs: 30_000, refetchFailed: false };
  it("segar sampai dua kali selang polling ditambah 15 detik", () => {
    expect(isStale({ ...base, now: 1_000_000 + 75_000 })).toBe(false);
    expect(isStale({ ...base, now: 1_000_000 + 75_001 })).toBe(true);
  });
  it("pembaruan yang gagal langsung basi; belum pernah dimuat tidak basi", () => {
    expect(isStale({ ...base, now: 1_000_000, refetchFailed: true })).toBe(true);
    expect(isStale({ ...base, updatedAt: 0, now: 5_000_000 })).toBe(false);
  });
});

type OpticalSeries = ReturnType<typeof opticalOption>["series"][number];
/** Seri pertama (RX ONU) adalah satu-satunya yang membawa pita dan garis baseline. */
function rxSeries(opt: ReturnType<typeof opticalOption>) {
  return opt.series[0] as Extract<OpticalSeries, { markArea: unknown }>;
}

describe("grafik redaman", () => {
  it("pita berlabel di tempat: kritis (bahaya), peringatan dan terlalu kuat (peringatan), baseline sebagai garis berlabel", () => {
    const opt = opticalOption(optical());
    const rx = rxSeries(opt);
    const bands = rx.markArea.data;
    expect(bands.map((b) => b[0]!.name)).toEqual(["Kritis < -27 dBm", "Peringatan < -25 dBm", "Terlalu kuat > -8 dBm"]);
    // Label pita selalu tinta dengan halo putih (bukan teks merah di atas pitanya)
    for (const b of bands) expect(b[0]!.label).toMatchObject({ color: "#111827", textBorderColor: "#FFFFFF", textBorderWidth: 3 });
    expect(rx.markLine?.data[0]).toMatchObject({ yAxis: -20.5, name: "Baseline instalasi -20,5 dBm" });
    // Sumbu mencakup ambang kritis - 2 dan nilai tertinggi (TX ONU 2,1 dBm)
    expect(opt.yAxis.min).toBe(-29);
    expect(opt.yAxis.max).toBe(3);
  });

  it("tiga seri dengan pola garis berbeda (identitas tidak hanya warna); titik null dilewati", () => {
    const opt = opticalOption(optical());
    expect(opt.series.map((s) => s.lineStyle.type)).toEqual(["solid", "dashed", "dotted"]);
    expect(opt.series[1]!.data).toHaveLength(1);
    expect(rxSeries(opt).markLine).toBeDefined();
    expect(rxSeries(opticalOption(optical({ baselineOnuRxDbm: null }))).markLine).toBeUndefined();
  });

  it("tooltip meloloskan teks (escapeHtml)", () => {
    const opt = opticalOption(optical());
    const html = opt.tooltip.formatter([{ axisValue: T0, marker: "", seriesName: "<b>x</b>", value: [T0, -21] }]);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
  });

  it("label pita dan tabel pengganti grafik", () => {
    expect(opticalBandLabels(optical().thresholds).critical).toBe("Kritis < -27 dBm");
    const table = opticalTable(optical());
    expect(table.columns).toEqual(["Waktu", "RX ONU", "TX ONU", "RX OLT"]);
    expect(table.rows[1]!.slice(1)).toEqual(["-28 dBm", "–", "-23 dBm"]);
  });
});

describe("grafik traffic", () => {
  it("seri bernama Unduh dan Unggah (kata, bukan panah); Unduh garis penuh dengan isian, Unggah putus-putus", () => {
    const opt = trafficOption([{ t: T0, rx: 1_000_000, tx: 200_000 }]);
    expect(opt.legend.data).toEqual(["Unduh", "Unggah"]);
    expect(opt.series[0]!.lineStyle.type).toBe("solid");
    expect(opt.series[0]).toHaveProperty("areaStyle");
    expect(opt.series[1]!.lineStyle.type).toBe("dashed");
  });
});

describe("linimasa status ONU", () => {
  const from = T0;
  const to = T0 + 60 * 60_000;
  const changes = [
    { time: iso(-30), state: "working" as const },
    { time: iso(30), state: "los" as const },
    { time: iso(45), state: "working" as const },
  ];

  it("segmen menutup rentang dan dipotong di batasnya", () => {
    const segs = stateSegments(changes, from, to);
    expect(segs).toEqual([
      { state: "working", from, to: T0 + 30 * 60_000 },
      { state: "los", from: T0 + 30 * 60_000, to: T0 + 45 * 60_000 },
      { state: "working", from: T0 + 45 * 60_000, to },
    ]);
  });

  it("ringkasan berlabel: persen per status dan jumlah perubahan", () => {
    const segs = stateSegments(changes, from, to);
    expect(timelineShares(segs)).toEqual([
      { state: "working", ms: 45 * 60_000, percent: 75 },
      { state: "los", ms: 15 * 60_000, percent: 25 },
    ]);
    expect(timelineSummary(segs)).toBe("Linimasa status ONU: Online 75%, LOS (putus optik) 25%. 2 perubahan status.");
    expect(timelineSummary([])).toBe("Linimasa status ONU: belum ada data.");
    expect(timelineSummary(stateSegments([changes[0]!], from, to))).toBe("Linimasa status ONU: Online 100%. Tidak ada perubahan status.");
  });
});

describe("hitung mundur grafik live", () => {
  it("m:ss dibulatkan ke atas, tidak pernah negatif", () => {
    expect(formatCountdown(300_000)).toBe("5:00");
    expect(formatCountdown(61_001)).toBe("1:02");
    expect(formatCountdown(999)).toBe("0:01");
    expect(formatCountdown(-5)).toBe("0:00");
  });
  it("menit dari maxDurationMs server, minimal 1", () => {
    expect(maxMinutesFrom(300_000)).toBe(5);
    expect(maxMinutesFrom(10_000)).toBe(1);
  });
});
