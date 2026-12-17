import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");

/**
 * Bilah atas kaca (h-14, z-30) menempel di atas <main> yang menjadi wadah gulir. Elemen sticky di dalam <main>
 * diukur dari tepi wadah gulir (padding tidak menggesernya), jadi `top-0` akan tersembunyi di bawah bilah atas.
 */
describe("bilah lengket di dalam kerangka", () => {
  const shell = read("components/layout/app-shell.tsx");
  const bars = read("components/ui/bars.tsx");

  it("bilah atas kerangka setinggi 56px dan <main> memberi ruang pt-14", () => {
    expect(shell).toMatch(/absolute top-0 left-0 z-30 flex h-14/);
    expect(shell).toMatch(/overflow-y-auto pt-14 scroll-pt-16/);
  });

  it("FilterBar dan ActionBar atas menempel di bawah bilah atas (top-14), tidak di top-0", () => {
    expect(bars).toContain('sticky && "sticky top-14 z-20"');
    expect(bars).toContain('"top-14 border-b"');
    expect(bars).not.toMatch(/sticky top-0/);
    expect(bars).not.toMatch(/"top-0 border-b"/);
  });
});
