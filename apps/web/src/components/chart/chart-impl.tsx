/** Implementasi grafik ECharts (dimuat malas, hanya modul yang dipakai: echarts/core). */
import { BarChart, LineChart } from "echarts/charts";
import { AriaComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import { AXIS_LABEL, AXIS_LINE, BASE_OPTION, SPLIT_LINE } from "./theme";

echarts.use([AriaComponent, BarChart, LineChart, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

export type ChartOption = Record<string, unknown>;

type Axis = Record<string, any>;

/** Sumbu memakai label 12px redup, garis sumbu dan kisi token, kecuali grafik menimpanya. */
function themeAxis(axis: Axis | Axis[] | undefined): Axis | Axis[] | undefined {
  if (!axis) return axis;
  const one = (a: Axis): Axis => ({
    ...a,
    axisLabel: { ...AXIS_LABEL, ...(a.axisLabel ?? {}) },
    axisLine: { ...(a.axisLine ?? {}), lineStyle: { ...AXIS_LINE.lineStyle, ...(a.axisLine?.lineStyle ?? {}) } },
    splitLine: { ...(a.splitLine ?? {}), lineStyle: { ...SPLIT_LINE.lineStyle, ...(a.splitLine?.lineStyle ?? {}) } },
  });
  return Array.isArray(axis) ? axis.map(one) : one(axis);
}

/** Gabung opsi dasar tema dengan opsi grafik (grid/tooltip/legend digabung dangkal, sumbu diberi gaya token). */
export function mergeOption(option: ChartOption, description?: string): ChartOption {
  const o = option as Record<string, any>;
  return {
    ...BASE_OPTION,
    ...o,
    aria: { enabled: true, ...(description ? { label: { description } } : {}) },
    grid: { ...BASE_OPTION.grid, ...(o.grid ?? {}) },
    tooltip: { ...BASE_OPTION.tooltip, ...(o.tooltip ?? {}) },
    legend: o.legend === false ? { show: false } : { ...BASE_OPTION.legend, ...(o.legend ?? {}) },
    xAxis: themeAxis(o.xAxis),
    yAxis: themeAxis(o.yAxis),
  };
}

export default function ChartImpl({ option, height, ariaLabel, describedBy, description }: { option: ChartOption; height: number; ariaLabel: string; describedBy?: string; description?: string }) {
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
    chart.current?.setOption(mergeOption(option, description) as never, { notMerge: true });
  }, [option, description]);

  // Kanvas ECharts diposisikan absolut di dalam pembungkus: lebar pikselnya tidak ikut menentukan lebar minimum
  // kartu (tanpa ini kartu di grid 1 kolom melebar melewati layar HP dan grafik terpotong di kanan).
  return (
    <div role="img" aria-label={ariaLabel} aria-describedby={describedBy} className="relative w-full min-w-0" style={{ height }}>
      <div ref={host} className="absolute inset-0" />
    </div>
  );
}
