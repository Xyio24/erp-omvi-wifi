/**
 * Grafik umum. Modul ECharts (±300 KB) dimuat malas supaya halaman lain tetap ringan; selama memuat
 * tampil kerangka kosong setinggi grafik (tanpa lompatan tata letak).
 */
import { lazy, Suspense } from "react";
import type { ChartOption } from "./chart-impl";

const ChartImpl = lazy(() => import("./chart-impl"));

export type { ChartOption };

export function Chart({ option, height = 260, ariaLabel }: { option: ChartOption; height?: number; ariaLabel: string }) {
  return (
    <Suspense fallback={<div className="animate-pulse rounded-lg bg-slate-50" style={{ height }} aria-busy="true" aria-label="Memuat grafik" />}>
      <ChartImpl option={option} height={height} ariaLabel={ariaLabel} />
    </Suspense>
  );
}
