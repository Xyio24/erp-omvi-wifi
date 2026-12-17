import { describe, expect, it } from "vitest";
import css from "../styles.css?raw";
import { CHART_SERIES, GLASS_TINT, MAP_PAINT, PALETTE } from "./palette";

const theme = css.slice(css.indexOf("@theme {"), css.indexOf("@layer base"));
const THEME: Record<string, string> = {};
for (const m of theme.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6,8})\s*;/g)) THEME[m[1]!] = m[2]!.toUpperCase();

const kebab = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
/** Nama shim lama (slate-*, brand-*) bukan token semantik dan tidak dicerminkan di palette.ts. */
const isShim = (name: string) => /^(slate|brand)-\d+$/.test(name);

describe("palette.ts sama dengan @theme di styles.css", () => {
  it.each(Object.entries(PALETTE))("%s", (key, value) => {
    expect(THEME[kebab(key)], `--color-${kebab(key)}`).toBe(value.toUpperCase());
  });

  it("setiap token semantik di @theme punya cermin di palette.ts", () => {
    const mirrored = new Set(Object.keys(PALETTE).map(kebab));
    const missing = Object.keys(THEME).filter((n) => !isShim(n) && !mirrored.has(n));
    expect(missing).toEqual([]);
  });

  it("seri grafik berurutan S1, S2, S3", () => {
    expect(CHART_SERIES).toEqual([PALETTE.chart1, PALETTE.chart2, PALETTE.chart3]);
  });

  it("cat peta hanya memakai nilai palet atau rgba turunan", () => {
    const allowed = new Set<string>(Object.values(PALETTE));
    for (const [k, v] of Object.entries(MAP_PAINT)) {
      expect(allowed.has(v) || v.startsWith("rgba("), k).toBe(true);
    }
  });

  it("tint kaca teks sama dengan kelas .glass", () => {
    const tint = Number(/\.glass\s*\{[^}]*--glass-tint:\s*([0-9.]+)/.exec(css)?.[1]);
    expect(tint).toBe(GLASS_TINT.text);
  });
});
