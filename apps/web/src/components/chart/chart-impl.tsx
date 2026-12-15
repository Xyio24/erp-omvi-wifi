/** Implementasi grafik ECharts (dimuat malas, hanya modul yang dipakai: echarts/core). */
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import { BASE_OPTION } from "./theme";

echarts.use([BarChart, LineChart, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

export type ChartOption = Record<string, unknown>;

/** Gabung opsi dasar tema dengan opsi grafik (grid/tooltip/legend digabung dangkal). */
export function mergeOption(option: ChartOption): ChartOption {
  const o = option as Record<string, any>;
  return {
    ...BASE_OPTION,
    ...o,
    grid: { ...BASE_OPTION.grid, ...(o.grid ?? {}) },
    tooltip: { ...BASE_OPTION.tooltip, ...(o.tooltip ?? {}) },
    legend: o.legend === false ? { show: false } : { ...BASE_OPTION.legend, ...(o.legend ?? {}) },
  };
}

export default function ChartImpl({ option, height, ariaLabel }: { option: ChartOption; height: number; ariaLabel: string }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const instance = echarts.init(el, undefined, { renderer: "canvas" });
    chart.current = instance;
    // Responsif: ikuti lebar kontainer (juga saat tab/aside berubah ukuran)
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(el);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption(mergeOption(option) as never, { notMerge: true });
  }, [option]);

  // Kanvas ECharts diposisikan absolut di dalam pembungkus: lebar pikselnya tidak ikut menentukan lebar minimum
  // kartu (tanpa ini kartu di grid 1 kolom melebar melewati layar HP dan grafik terpotong di kanan).
  return (
    <div role="img" aria-label={ariaLabel} className="relative w-full min-w-0" style={{ height }}>
      <div ref={host} className="absolute inset-0" />
    </div>
  );
}
