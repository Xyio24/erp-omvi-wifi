/**
 * Logika murni halaman NOC dan grafik NOC (tanpa React, tanpa API, diuji langsung):
 * - peta status ONU (label dari @omvi/core, keluarga status dari lib/status ONU_PHASE);
 * - batang status ONU bertumpuk dan ringkasannya;
 * - opsi ECharts redaman (pita ambang berlabel di tempat, garis baseline) dan traffic lewat API grafik 7a;
 * - segmen dan ringkasan linimasa status ONU;
 * - penanda data basi dan hitung mundur grafik live.
 */
import { ONU_STATE_LABELS } from "@omvi/core";
import {
  AXIS_LABEL,
  AXIS_LINE,
  bandsMarkArea,
  escapeHtml,
  fmtBps,
  fmtDayTime,
  fmtNumber,
  seriesStyle,
  SPLIT_LINE,
  thresholdBand,
  thresholdLine,
} from "../components/chart/theme";
import { ONU_PHASE, type StatusMeta } from "../lib/status";
import type { OnuStateKey, OpticalHistory, OpticalLevel } from "../lib/types";

// ---------------------------------------------------------------------------
// Status ONU dan level redaman
// ---------------------------------------------------------------------------

export const ONU_STATE_KEYS: readonly OnuStateKey[] = ["working", "dying_gasp", "los", "auth_failed", "offline", "sync_mib", "logging", "unknown"];

/** Status ONU: label dari @omvi/core (sama dengan teks di profil dan panduan), keluarga dan glyph dari ONU_PHASE. */
export const ONU_STATE_STATUS: Record<OnuStateKey, StatusMeta> = Object.fromEntries(
  ONU_STATE_KEYS.map((k) => [k, { ...ONU_PHASE[k]!, label: ONU_STATE_LABELS[k] }]),
) as Record<OnuStateKey, StatusMeta>;

export const onuStateLabel = (s: string) => ONU_STATE_LABELS[s as OnuStateKey] ?? s;

/** Level redaman dari API (ok/warning/high/critical). "Terlalu kuat" peringatan, bukan ungu (Q2). */
export const OPTICAL_LEVEL_STATUS: Record<OpticalLevel, StatusMeta> = {
  ok: { label: "Normal", family: "success" },
  warning: { label: "Peringatan", family: "warning" },
  high: { label: "Terlalu kuat", family: "warning" },
  critical: { label: "Kritis", family: "danger" },
};

// ---------------------------------------------------------------------------
// Batang status ONU (ringkasan NOC)
// ---------------------------------------------------------------------------

export interface StateShare {
  state: OnuStateKey;
  count: number;
  /** Persen dari total, dibulatkan untuk teks (lebar batang memakai `fraction`). */
  percent: number;
  fraction: number;
}

/** Bagian per status untuk batang bertumpuk: Online dulu, lalu gangguan, hanya yang jumlahnya > 0. */
export function onuStateShares(byState: Partial<Record<OnuStateKey, number>>, total: number): StateShare[] {
  if (total <= 0) return [];
  return ONU_STATE_KEYS.flatMap((state) => {
    const count = byState[state] ?? 0;
    if (count <= 0) return [];
    const fraction = count / total;
    return [{ state, count, fraction, percent: Math.round(fraction * 1000) / 10 }];
  });
}

/** Kalimat untuk pembaca layar dan judul batang: "120 ONU: Online 110 (91,7%), LOS (putus optik) 10 (8,3%)". */
export function onuStateSummary(shares: readonly StateShare[], total: number): string {
  if (total <= 0 || shares.length === 0) return "Belum ada data status ONU.";
  return `${fmtNumber(total)} ONU: ${shares.map((s) => `${onuStateLabel(s.state)} ${fmtNumber(s.count)} (${fmtNumber(s.percent)}%)`).join(", ")}.`;
}

// ---------------------------------------------------------------------------
// Data basi
// ---------------------------------------------------------------------------

/**
 * Data ringkasan dianggap basi bila pembaruan terakhir gagal (data lama masih tampil) atau umurnya lebih dari
 * dua kali selang polling ditambah jeda 15 detik (tab di latar, jaringan lambat).
 */
export function isStale({ updatedAt, now, intervalMs, refetchFailed }: { updatedAt: number; now: number; intervalMs: number; refetchFailed: boolean }): boolean {
  if (updatedAt <= 0) return false;
  if (refetchFailed) return true;
  return now - updatedAt > intervalMs * 2 + 15_000;
}

// ---------------------------------------------------------------------------
// Grafik redaman
// ---------------------------------------------------------------------------

type Point = [number, number];

function opticalPairs(data: OpticalHistory, pick: (p: OpticalHistory["points"][number]) => number | null): Point[] {
  return data.points.flatMap((p) => {
    const v = pick(p);
    return v === null ? [] : [[new Date(p.time).getTime(), v] as Point];
  });
}

const dbm = (v: number) => `${fmtNumber(v)} dBm`;

/** Label pita ambang di tempat (teks ink berhalo putih, bukan legenda warna di bawah grafik). */
export function opticalBandLabels(t: OpticalHistory["thresholds"]) {
  return {
    critical: `Kritis < ${dbm(t.rxCritDbm)}`,
    warning: `Peringatan < ${dbm(t.rxWarnDbm)}`,
    high: `Terlalu kuat > ${dbm(t.rxHighDbm)}`,
  };
}

/**
 * Opsi grafik redaman: RX ONU (S1 penuh), TX ONU (S2 putus-putus), RX OLT (S3 titik; satu-satunya grafik tiga
 * seri), pita kritis (bahaya), peringatan dan terlalu kuat (peringatan) berlabel di tempat, dan garis baseline.
 */
export function opticalOption(data: OpticalHistory) {
  const t = data.thresholds;
  const rx = opticalPairs(data, (p) => p.onuRxDbm);
  const tx = opticalPairs(data, (p) => p.onuTxDbm);
  const olt = opticalPairs(data, (p) => p.oltRxDbm);
  const values = [...rx, ...tx, ...olt].map((x) => x[1]);
  if (data.baselineOnuRxDbm !== null) values.push(data.baselineOnuRxDbm);
  const min = Math.floor(Math.min(t.rxCritDbm - 2, ...values));
  const max = Math.ceil(Math.max(t.rxHighDbm + 2, ...values));
  const labels = opticalBandLabels(t);
  return {
    legend: { data: ["RX ONU", "TX ONU", "RX OLT"] },
    tooltip: {
      formatter: (params: Array<{ axisValue: number; marker: string; seriesName: string; value: [number, number] }>) =>
        `${escapeHtml(fmtDayTime(params[0]!.axisValue))}<br/>${params.map((p) => `${p.marker} ${escapeHtml(p.seriesName)}: ${escapeHtml(dbm(p.value[1]))}`).join("<br/>")}`,
    },
    xAxis: {
      type: "time",
      axisLine: AXIS_LINE,
      axisLabel: { ...AXIS_LABEL, formatter: (v: number) => fmtDayTime(v), hideOverlap: true },
      min: new Date(data.from).getTime(),
      max: new Date(data.to).getTime(),
    },
    yAxis: { type: "value", min, max, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => `${v}` }, name: "dBm", nameTextStyle: { ...AXIS_LABEL, align: "left" }, splitLine: SPLIT_LINE },
    series: [
      {
        name: "RX ONU",
        type: "line",
        ...seriesStyle(0),
        // Titik hanya bila datanya sedikit (beberapa sampel), supaya sampel tunggal tetap terlihat
        showSymbol: rx.length < 40,
        data: rx,
        markArea: bandsMarkArea([
          thresholdBand({ from: min, to: t.rxCritDbm, family: "danger", label: labels.critical }),
          thresholdBand({ from: t.rxCritDbm, to: t.rxWarnDbm, family: "warning", label: labels.warning }),
          thresholdBand({ from: t.rxHighDbm, to: max, family: "warning", label: labels.high }),
        ]),
        markLine: data.baselineOnuRxDbm !== null ? thresholdLine({ value: data.baselineOnuRxDbm, label: `Baseline instalasi ${dbm(data.baselineOnuRxDbm)}` }) : undefined,
      },
      { name: "TX ONU", type: "line", ...seriesStyle(1), data: tx },
      { name: "RX OLT", type: "line", ...seriesStyle(2), data: olt },
    ],
  };
}

/** Data tabel pengganti grafik redaman (tombol "Tabel"). */
export function opticalTable(data: OpticalHistory) {
  const cell = (v: number | null) => (v === null ? "–" : dbm(v));
  return {
    columns: ["Waktu", "RX ONU", "TX ONU", "RX OLT"],
    rows: data.points.map((p) => [fmtDayTime(new Date(p.time).getTime()), cell(p.onuRxDbm), cell(p.onuTxDbm), cell(p.oltRxDbm)]),
  };
}

// ---------------------------------------------------------------------------
// Grafik traffic
// ---------------------------------------------------------------------------

export interface TrafficPoint {
  t: number;
  rx: number | null;
  tx: number | null;
}

/** Nama seri traffic: kata, bukan panah (dibaca pembaca layar dan mudah dipahami). */
export const TRAFFIC_SERIES = { rx: "Unduh", tx: "Unggah" } as const;

/** Opsi grafik traffic: Unduh (S1 penuh + isian 8%), Unggah (S2 putus-putus). */
export function trafficOption(points: readonly TrafficPoint[], range?: { from: number; to: number }) {
  const series = (pick: (p: TrafficPoint) => number | null) => points.map((p) => [p.t, pick(p)] as [number, number | null]);
  return {
    legend: { data: [TRAFFIC_SERIES.rx, TRAFFIC_SERIES.tx] },
    tooltip: {
      formatter: (params: Array<{ axisValue: number; marker: string; seriesName: string; value: [number, number | null] }>) =>
        `${escapeHtml(fmtDayTime(params[0]!.axisValue))}<br/>${params.map((p) => `${p.marker} ${escapeHtml(p.seriesName)}: ${escapeHtml(fmtBps(p.value[1]))}`).join("<br/>")}`,
    },
    xAxis: { type: "time", axisLine: AXIS_LINE, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => fmtDayTime(v), hideOverlap: true }, ...(range ? { min: range.from, max: range.to } : {}) },
    yAxis: { type: "value", min: 0, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => fmtBps(v) }, splitLine: SPLIT_LINE },
    series: [
      { name: TRAFFIC_SERIES.rx, type: "line", ...seriesStyle(0, { area: true }), data: series((p) => p.rx) },
      { name: TRAFFIC_SERIES.tx, type: "line", ...seriesStyle(1), data: series((p) => p.tx) },
    ],
  };
}

export function trafficTable(points: readonly TrafficPoint[]) {
  return {
    columns: ["Waktu", TRAFFIC_SERIES.rx, TRAFFIC_SERIES.tx],
    rows: points.map((p) => [fmtDayTime(p.t), fmtBps(p.rx), fmtBps(p.tx)]),
  };
}

// ---------------------------------------------------------------------------
// Linimasa status ONU
// ---------------------------------------------------------------------------

export interface StateSegment {
  state: OnuStateKey;
  from: number;
  to: number;
}

/** Ubah titik perubahan status menjadi segmen berurutan yang menutup [from, to]. */
export function stateSegments(changes: ReadonlyArray<{ time: string; state: OnuStateKey }>, from: number, to: number): StateSegment[] {
  const out: StateSegment[] = [];
  changes.forEach((c, i) => {
    const start = Math.max(new Date(c.time).getTime(), from);
    const end = Math.min(i + 1 < changes.length ? new Date(changes[i + 1]!.time).getTime() : to, to);
    if (end > start) out.push({ state: c.state, from: start, to: end });
  });
  return out;
}

/** Lama tiap status di linimasa (urutan kemunculan pertama), dengan persen dari rentang yang tertutup data. */
export function timelineShares(segments: readonly StateSegment[]): Array<{ state: OnuStateKey; ms: number; percent: number }> {
  const covered = segments.reduce((s, x) => s + (x.to - x.from), 0);
  if (covered <= 0) return [];
  const order: OnuStateKey[] = [];
  const total = new Map<OnuStateKey, number>();
  for (const s of segments) {
    if (!total.has(s.state)) order.push(s.state);
    total.set(s.state, (total.get(s.state) ?? 0) + (s.to - s.from));
  }
  return order.map((state) => {
    const ms = total.get(state)!;
    return { state, ms, percent: Math.round((ms / covered) * 1000) / 10 };
  });
}

/** Ringkasan linimasa untuk aria-label: "Linimasa status ONU: Online 91,7%, LOS (putus optik) 8,3%. 2 perubahan status." */
export function timelineSummary(segments: readonly StateSegment[]): string {
  const shares = timelineShares(segments);
  if (shares.length === 0) return "Linimasa status ONU: belum ada data.";
  const changes = Math.max(0, segments.length - 1);
  const parts = shares.map((s) => `${onuStateLabel(s.state)} ${fmtNumber(s.percent)}%`).join(", ");
  return `Linimasa status ONU: ${parts}. ${changes === 0 ? "Tidak ada perubahan status." : `${fmtNumber(changes)} perubahan status.`}`;
}

/** Segmen cukup lebar untuk label di dalamnya (sisanya dibaca dari keterangan di bawah batang). */
export const SEGMENT_LABEL_MIN_FRACTION = 0.18;

// ---------------------------------------------------------------------------
// Grafik live
// ---------------------------------------------------------------------------

/** Sisa waktu "m:ss" (dibulatkan ke atas per detik; tidak pernah negatif). */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Lama maksimum dalam menit untuk kalimat (minimal 1). */
export const maxMinutesFrom = (maxDurationMs: number) => Math.max(1, Math.round(maxDurationMs / 60_000));
