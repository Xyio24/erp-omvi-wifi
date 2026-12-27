import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Sumber tanpa komentar: komentar memuat "<main>" dan tanda ">" yang akan memutus pemindaian tag. */
const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

/** Token kelas (className berupa string biasa) dari tag JSX pembuka pertama dengan nama itu. */
function classTokens(text: string, name: string): string[] {
  const start = text.search(new RegExp(`<${name}\\s`));
  expect(start, `<${name}> tidak ditemukan`).toBeGreaterThanOrEqual(0);
  const end = text.indexOf(">", text.indexOf("className=", start));
  const m = /className="([^"]*)"/.exec(text.slice(start, end));
  expect(m, `className string biasa pada <${name}> tidak ditemukan`).not.toBeNull();
  return m![1]!.split(/\s+/).filter(Boolean);
}

/**
 * Seluruh isi staf bergulir di dalam <main>, dokumen sendiri tidak boleh punya ruang gulir. Elemen sr-only
 * (position: absolute tanpa offset) memakai ancestor berposisi terdekat sebagai acuan: bila <main> tidak berposisi,
 * acuannya pembungkus di luar wadah gulir, elemen itu tidak terpotong, dan posisinya yang melewati tinggi layar
 * memperluas dokumen. Roda mouse di bilah atas, PageDown dan End lalu menggeser seluruh kerangka ke atas.
 * Perilaku ini diukur di browser oleh E2E 15; uji ini menjaga sumbernya tanpa menunggu job E2E.
 */
describe("wadah gulir kerangka berposisi", () => {
  it("<main> kerangka staf: overflow-y-auto dan relative", () => {
    const tokens = classTokens(read("components/layout/app-shell.tsx"), "main");
    expect(tokens).toContain("overflow-y-auto");
    expect(tokens).toContain("relative");
  });
});
