import { describe, expect, it } from "vitest";
import { receiptPageCss, thermalPageHeightMm, THERMAL_FALLBACK_MM } from "./page-css";

describe("ukuran kertas kuitansi", () => {
  it("A5 tetap A5 tegak dengan margin 10mm", () => {
    expect(receiptPageCss("a5")).toBe("@page { size: A5 portrait; margin: 10mm; }");
  });

  it("struk 58 mm memakai dua panjang yang sah, tidak pernah kata kunci auto", () => {
    const css = receiptPageCss("58mm", 377);
    expect(css).toMatch(/size: 58mm \d+mm;/);
    expect(css).not.toContain("auto");
    expect(css).toContain("margin: 2mm");
  });

  it("tinggi struk mengikuti isi ditambah margin dan cadangan", () => {
    // 377px = 99,75mm, dibulatkan ke atas 100mm + 2 x 2mm margin + 6mm cadangan
    expect(thermalPageHeightMm(377)).toBe(110);
    // isi sangat pendek tetap minimal 60mm; isi tidak wajar dibatasi
    expect(thermalPageHeightMm(10)).toBe(60);
    expect(thermalPageHeightMm(1_000_000)).toBe(1000);
  });

  it("sebelum isi terukur memakai tinggi cadangan, bukan kertas bawaan printer", () => {
    for (const v of [undefined, null, 0, -5, Number.NaN]) expect(thermalPageHeightMm(v)).toBe(THERMAL_FALLBACK_MM);
    expect(receiptPageCss("58mm")).toBe(`@page { size: 58mm ${THERMAL_FALLBACK_MM}mm; margin: 2mm; }`);
  });
});
