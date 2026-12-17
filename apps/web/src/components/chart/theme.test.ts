import { describe, expect, it } from "vitest";
import { CHART_BANDS, CHART_SERIES, PALETTE } from "../../lib/palette";
import { BASE_OPTION, CHART_COLORS, escapeHtml, seriesStyle, summarizeSeries, thresholdBand, thresholdLine, totalLineStyle } from "./theme";

describe("escapeHtml", () => {
  it("menetralkan tag dan atribut berbahaya di nama paket/area", () => {
    const out = escapeHtml(`<img src=x onerror="alert('x')">&`);
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain('"');
    expect(out).toBe("&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;");
  });
  it("teks biasa tidak berubah", () => {
    expect(escapeHtml("Paket 20 Mbps")).toBe("Paket 20 Mbps");
  });
});

describe("seriesStyle", () => {
  it("identitas seri tidak hanya warna: S1 penuh, S2 putus-putus, S3 titik", () => {
    expect(seriesStyle(0).lineStyle).toMatchObject({ color: CHART_SERIES[0], type: "solid", width: 2 });
    expect(seriesStyle(1).lineStyle).toMatchObject({ color: CHART_SERIES[1], type: "dashed", width: 1.5 });
    expect(seriesStyle(2).lineStyle).toMatchObject({ color: CHART_SERIES[2], type: "dotted", width: 1.5 });
  });
  it("isian area 8% hanya untuk seri kunci S1", () => {
    expect(seriesStyle(0, { area: true })).toHaveProperty("areaStyle.opacity", 0.08);
    expect(seriesStyle(1, { area: true })).not.toHaveProperty("areaStyle");
  });
  it("garis total memakai tinta dengan label ujung, bukan warna seri", () => {
    expect(totalLineStyle().lineStyle.color).toBe(PALETTE.ink);
    expect(totalLineStyle().endLabel.show).toBe(true);
  });
});

describe("pita dan garis ambang", () => {
  it("pita bahaya memakai warna pita dan label tinta berhalo putih 3px", () => {
    const [start, end] = thresholdBand({ to: -27, family: "danger", label: "Kritis < -27 dBm" });
    expect(start).toMatchObject({ name: "Kritis < -27 dBm", yAxis: "min", itemStyle: { color: CHART_BANDS.danger } });
    expect(start!.label).toMatchObject({ color: PALETTE.ink, textBorderColor: PALETTE.surface, textBorderWidth: 3 });
    expect(end).toEqual({ yAxis: -27 });
  });
  it("batas atas kosong berarti sampai maksimum", () => {
    const [start, end] = thresholdBand({ from: -8, family: "warning", label: "Terlalu kuat > -8 dBm" });
    expect(start!.yAxis).toBe(-8);
    expect(end).toEqual({ yAxis: "max" });
  });
  it("garis ambang tidak pernah teks merah di atas pita", () => {
    const line = thresholdLine({ value: -25, label: "Peringatan" });
    expect(line.label.color).toBe(PALETTE.ink);
    expect(line.data).toEqual([{ yAxis: -25, name: "Peringatan" }]);
  });
});

describe("summarizeSeries", () => {
  it("terbaru, terendah, tertinggi, dan jumlah lewat ambang; null dilewati", () => {
    const s = summarizeSeries("RX ONU", [-20, null, -28, -22.5], {
      format: (n) => `${n} dBm`,
      below: { value: -27, label: "di bawah batas kritis" },
    });
    expect(s).toBe("RX ONU: terbaru -22.5 dBm, terendah -28 dBm, tertinggi -20 dBm, 1 kali di bawah batas kritis.");
  });
  it("tidak pernah lewat ambang ditulis jelas", () => {
    expect(summarizeSeries("Unduh", [1, 2], { above: { value: 5, label: "di atas kapasitas" } })).toContain("tidak pernah di atas kapasitas");
  });
  it("seri kosong", () => {
    expect(summarizeSeries("Unggah", [null, undefined])).toBe("Unggah: tidak ada data.");
  });
});

describe("opsi dasar dan adaptor lama", () => {
  it("legenda tidak bisa diklik untuk menyembunyikan seri, tanpa animasi, warna dari palet", () => {
    expect(BASE_OPTION.animation).toBe(false);
    expect(BASE_OPTION.legend).toMatchObject({ selectedMode: false });
    expect(BASE_OPTION.color).toEqual([...CHART_SERIES]);
  });
  it("CHART_COLORS lama hanya menunjuk nilai palet", () => {
    const allowed = new Set<string>(Object.values(PALETTE));
    for (const [k, v] of Object.entries(CHART_COLORS)) expect(allowed.has(v), k).toBe(true);
  });
});
