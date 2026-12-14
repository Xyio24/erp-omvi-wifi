/**
 * Tema grafik (tema terang) dan pemformat angka/tanggal Indonesia. Palet kategorikal berurutan tetap
 * (jangan diputar): biru, jingga, aqua, ungu, magenta, hijau. Status memakai merah/kuning sesuai ambang.
 */
import { BUSINESS_TIMEZONE } from "@omvi/core";

export const CHART_COLORS = {
  blue: "#257de0",
  orange: "#f47230",
  aqua: "#00b894",
  violet: "#6a4ce2",
  magenta: "#ee7fac",
  green: "#008a17",
  grid: "#e7e7e7",
  axis: "#c2c2c2",
  text: "#191919",
  textSecondary: "#666666",
  warning: "#fbb315",
  critical: "#dc3c3d",
} as const;

export const SERIES_ORDER = [
  CHART_COLORS.blue,
  CHART_COLORS.orange,
  CHART_COLORS.aqua,
  CHART_COLORS.violet,
  CHART_COLORS.magenta,
  CHART_COLORS.green,
];

const NUMBER = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
const COMPACT = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });
const MONTH = new Intl.DateTimeFormat("id-ID", { month: "short", year: "2-digit", timeZone: "UTC" });
const TIME = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TIMEZONE, hour12: false });
const DAY_TIME = new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TIMEZONE, hour12: false });
const TIME_SEC = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: BUSINESS_TIMEZONE, hour12: false });

export const fmtNumber = (n: number) => NUMBER.format(n);
export const fmtCompact = (n: number) => COMPACT.format(n);
export const fmtRupiah = (n: number) => `Rp ${NUMBER.format(n)}`;
/** Rupiah ringkas untuk sumbu: "Rp 1,5 jt". */
export function fmtRupiahShort(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `Rp ${NUMBER.format(n / 1_000_000_000)} M`;
  if (abs >= 1_000_000) return `Rp ${NUMBER.format(n / 1_000_000)} jt`;
  if (abs >= 1_000) return `Rp ${NUMBER.format(n / 1_000)} rb`;
  return `Rp ${NUMBER.format(n)}`;
}

/** "2026-03" -> "Mar 26". */
export function fmtMonth(key: string): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  return MONTH.format(new Date(Date.UTC(y, m - 1, 1)));
}

export const fmtClock = (ms: number, withSeconds = false) => (withSeconds ? TIME_SEC : TIME).format(new Date(ms));
export const fmtDayTime = (ms: number) => DAY_TIME.format(new Date(ms));

/** bps -> "12,5 Mbps". */
export function fmtBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return "–";
  if (bps >= 1_000_000_000) return `${NUMBER.format(bps / 1_000_000_000)} Gbps`;
  if (bps >= 1_000_000) return `${NUMBER.format(bps / 1_000_000)} Mbps`;
  if (bps >= 1_000) return `${NUMBER.format(bps / 1_000)} Kbps`;
  return `${NUMBER.format(bps)} bps`;
}

/** Opsi dasar: grid tipis, sumbu redup, tooltip ringan. Digabung dengan opsi grafik. */
export const BASE_OPTION = {
  animation: false,
  color: SERIES_ORDER,
  textStyle: { color: CHART_COLORS.textSecondary, fontFamily: "inherit" },
  grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
  tooltip: {
    trigger: "axis",
    confine: true,
    backgroundColor: "#ffffff",
    borderColor: CHART_COLORS.grid,
    textStyle: { color: CHART_COLORS.text, fontSize: 12 },
  },
  legend: { top: 0, left: 0, icon: "roundRect", itemWidth: 10, itemHeight: 10, textStyle: { color: CHART_COLORS.textSecondary } },
} as const;

export const AXIS_LINE = { lineStyle: { color: CHART_COLORS.axis } };
export const SPLIT_LINE = { lineStyle: { color: CHART_COLORS.grid } };

/** Escape teks dinamis (nama paket/area dll.) sebelum dimasukkan ke formatter tooltip ECharts, karena tooltip dirender sebagai HTML. */
export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
