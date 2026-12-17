/**
 * API grafik (2.4): tema terang, gaya seri, pita dan garis ambang berlabel, ringkasan untuk pembaca layar,
 * dan pemformat angka/tanggal Indonesia. Halaman (dashboard, NOC) hanya mengoper data lewat helper ini.
 *
 * Aturan: maksimal 3 seri; identitas seri tidak pernah warna saja (S1 garis penuh, S2 putus-putus, S3 titik,
 * plus legenda untuk 2 seri atau lebih). S3 (magenta) hanya di grafik redaman NOC yang punya 3 garis.
 * Warna status hanya untuk tanda status (pita ambang, batang utilisasi), tidak pernah untuk seri.
 * Kanvas tidak bisa membaca variabel CSS: semua nilai dari lib/palette.ts (diuji sama dengan styles.css).
 */
import { BUSINESS_TIMEZONE } from "@omvi/core";
import { escapeHtml } from "../../lib/html";
import { CHART_BANDS, CHART_SERIES, PALETTE } from "../../lib/palette";

export { escapeHtml };

/** Tumpukan huruf eksplisit: kanvas tidak mewarisi font-family dari CSS. */
export const CHART_FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';

export const CHART_TOKENS = {
  text: PALETTE.ink,
  textMuted: PALETTE.inkMuted,
  grid: PALETTE.outline,
  axis: PALETTE.chartAxis,
  surface: PALETTE.surface,
} as const;

/** Tanda status di grafik (batang utilisasi PON, segmen lini masa): selalu bersama label nilai/teks. */
export const STATUS_MARK = {
  success: PALETTE.success,
  warning: PALETTE.warning,
  danger: PALETTE.danger,
  neutral: PALETTE.inkMuted,
} as const;

/**
 * ADAPTER LAMA (sementara sampai dashboard.tsx dan noc-charts.tsx pindah ke seriesStyle/thresholdBand di 7b).
 * Nama lama dipetakan ke palet baru: biru = S1, jingga/aqua = S2, ungu/magenta = S3, hijau = sukses.
 */
export const CHART_COLORS = {
  blue: PALETTE.chart1,
  orange: PALETTE.chart2,
  aqua: PALETTE.chart2,
  violet: PALETTE.chart3,
  magenta: PALETTE.chart3,
  green: PALETTE.success,
  grid: PALETTE.outline,
  axis: PALETTE.chartAxis,
  text: PALETTE.ink,
  textSecondary: PALETTE.inkMuted,
  warning: PALETTE.warning,
  critical: PALETTE.danger,
} as const;

/** Urutan seri: S1 #0071E3, S2 #0D9488, S3 #A21CAF. */
export const SERIES_ORDER: readonly string[] = CHART_SERIES;

export type SeriesSlot = 0 | 1 | 2;

const LINE_TYPES = ["solid", "dashed", "dotted"] as const;
const LINE_WIDTHS = [2, 1.5, 1.5] as const;

/**
 * Gaya seri garis per slot: S1 penuh 2px (opsi isian area 8% untuk seri kunci), S2 putus-putus 1,5px,
 * S3 titik 1,5px. Simbol hanya muncul saat disorot (tooltip), tanpa animasi.
 */
export function seriesStyle(slot: SeriesSlot, opts: { area?: boolean } = {}) {
  const color = CHART_SERIES[slot];
  return {
    color,
    showSymbol: false,
    symbol: "circle",
    symbolSize: 6,
    lineStyle: { color, width: LINE_WIDTHS[slot], type: LINE_TYPES[slot] },
    itemStyle: { color },
    ...(opts.area && slot === 0 ? { areaStyle: { color, opacity: 0.08 } } : {}),
  };
}

/** Gaya batang: celah putih 2px antar batang dan segmen bertumpuk (garis tepi 1px warna permukaan). */
export function barStyle(slot: SeriesSlot = 0) {
  return { color: CHART_SERIES[slot], itemStyle: { color: CHART_SERIES[slot], borderColor: PALETTE.surface, borderWidth: 1 } };
}

/** Garis total turunan (mis. Laba kas): tinta 2px dengan label di ujung, bukan kategori warna. */
export function totalLineStyle() {
  return {
    color: PALETTE.ink,
    showSymbol: false,
    lineStyle: { color: PALETTE.ink, width: 2, type: "solid" as const },
    itemStyle: { color: PALETTE.ink },
    endLabel: { show: true, color: PALETTE.ink, fontFamily: CHART_FONT, fontSize: 12 },
  };
}

/** Label di atas pita/garis ambang: tinta dengan halo putih 3px (15,7:1 di atas pita). */
const BAND_LABEL = {
  color: PALETTE.ink,
  fontFamily: CHART_FONT,
  fontSize: 12,
  textBorderColor: PALETTE.surface,
  textBorderWidth: 3,
} as const;

export type BandFamily = keyof typeof CHART_BANDS;

/**
 * Satu entri markArea untuk pita ambang horizontal, mis. thresholdBand({ to: -27, family: "danger",
 * label: "Kritis < -27 dBm" }). Batas yang tidak diisi berarti tak terhingga ke arah itu.
 */
export function thresholdBand({ from, to, family, label }: { from?: number; to?: number; family: BandFamily; label: string }) {
  return [
    {
      name: label,
      yAxis: from ?? "min",
      itemStyle: { color: CHART_BANDS[family] },
      label: { ...BAND_LABEL, show: true, position: "insideTopLeft" as const, formatter: label },
    },
    { yAxis: to ?? "max" },
  ];
}

/** Bungkus beberapa pita menjadi markArea sebuah seri. */
export function bandsMarkArea(bands: readonly ReturnType<typeof thresholdBand>[]) {
  return { silent: true, data: bands };
}

/** Garis ambang horizontal berlabel (putus-putus tinta, label berhalo di ujung kanan). */
export function thresholdLine({ value, label }: { value: number; label: string }) {
  return {
    silent: true,
    symbol: "none",
    lineStyle: { color: PALETTE.ink, type: "dashed" as const, width: 1 },
    label: { ...BAND_LABEL, position: "insideEndTop" as const, formatter: label },
    data: [{ yAxis: value, name: label }],
  };
}

const NUMBER = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
const MONTH = new Intl.DateTimeFormat("id-ID", { month: "short", year: "2-digit", timeZone: "UTC" });
const TIME = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TIMEZONE, hour12: false });
const DAY_TIME = new Intl.DateTimeFormat("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: BUSINESS_TIMEZONE, hour12: false });
const TIME_SEC = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: BUSINESS_TIMEZONE, hour12: false });

export const fmtNumber = (n: number) => NUMBER.format(n);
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

/**
 * Ringkasan satu seri untuk pembaca layar: nilai terbaru, terendah, tertinggi, dan berapa kali melewati
 * ambang. Nilai kosong (null) dilewati. Murni (diuji).
 */
export function summarizeSeries(
  name: string,
  values: readonly (number | null | undefined)[],
  opts: { format?: (n: number) => string; below?: { value: number; label: string }; above?: { value: number; label: string } } = {},
): string {
  const fmt = opts.format ?? fmtNumber;
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) return `${name}: tidak ada data.`;
  const parts = [`terbaru ${fmt(nums[nums.length - 1]!)}`, `terendah ${fmt(Math.min(...nums))}`, `tertinggi ${fmt(Math.max(...nums))}`];
  if (opts.below) {
    const n = nums.filter((v) => v < opts.below!.value).length;
    parts.push(n === 0 ? `tidak pernah ${opts.below.label}` : `${n} kali ${opts.below.label}`);
  }
  if (opts.above) {
    const n = nums.filter((v) => v > opts.above!.value).length;
    parts.push(n === 0 ? `tidak pernah ${opts.above.label}` : `${n} kali ${opts.above.label}`);
  }
  return `${name}: ${parts.join(", ")}.`;
}

/** Opsi dasar: teks tinta, sumbu redup di luar area plot, kisi tipis, tooltip putih melayang, tanpa animasi. */
export const BASE_OPTION = {
  animation: false,
  color: [...CHART_SERIES],
  textStyle: { color: PALETTE.ink, fontFamily: CHART_FONT, fontSize: 12 },
  grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
  tooltip: {
    trigger: "axis",
    confine: true,
    backgroundColor: PALETTE.surface,
    borderColor: PALETTE.outline,
    borderWidth: 1,
    padding: [8, 12],
    textStyle: { color: PALETTE.ink, fontSize: 12, fontFamily: CHART_FONT },
    extraCssText: "border-radius:12px;box-shadow:0 4px 12px rgb(0 0 0 / 0.1);font-variant-numeric:tabular-nums;",
  },
  legend: {
    top: 0,
    left: 0,
    selectedMode: false,
    icon: "roundRect",
    itemWidth: 16,
    itemHeight: 4,
    textStyle: { color: PALETTE.ink, fontFamily: CHART_FONT, fontSize: 12 },
  },
} as const;

/** Sumbu: garis #D1D5DB, label 12px #6B7280 di luar area plot (containLabel), kisi #E5E7EB. */
export const AXIS_LINE = { lineStyle: { color: PALETTE.chartAxis } };
export const AXIS_LABEL = { color: PALETTE.inkMuted, fontSize: 12, fontFamily: CHART_FONT };
export const SPLIT_LINE = { lineStyle: { color: PALETTE.outline } };
