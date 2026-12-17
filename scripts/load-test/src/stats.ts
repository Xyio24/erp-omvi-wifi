/** Statistik latensi (murni). */

/** Persentil nearest-rank dari data yang sudah terurut naik. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

export interface LatencySummary {
  count: number;
  errors: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
  /** Permintaan sukses per detik selama durasi pengukuran. */
  rps: number;
}

export function summarize(latenciesMs: readonly number[], errors: number, durationMs: number): LatencySummary {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((s, x) => s + x, 0);
  return {
    count: sorted.length,
    errors,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.at(-1) ?? Number.NaN,
    mean: sorted.length ? sum / sorted.length : Number.NaN,
    rps: durationMs > 0 ? sorted.length / (durationMs / 1000) : 0,
  };
}

/** Target p95 (ms) endpoint daftar & dashboard pada 2.000 pelanggan. */
export const P95_TARGET_MS = 500;

export function formatMs(v: number): string {
  if (Number.isNaN(v)) return "-";
  return v >= 100 ? v.toFixed(0) : v.toFixed(1);
}
