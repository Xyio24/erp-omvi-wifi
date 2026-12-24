import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e !== "vendor") out.push(...sourceFiles(p));
    } else if (/\.tsx$/.test(e) && !/\.test\.tsx$/.test(e)) out.push(p);
  }
  return out;
}

const FILES = sourceFiles(SRC).map((f) => ({ rel: relative(SRC, f).replace(/\\/g, "/"), text: readFileSync(f, "utf8") }));

/** Teks tag JSX pembuka dari indeks `<`: berhenti di `>` pertama di luar kurung kurawal dan tanda kutip. */
function openingTag(text: string, start: number): string {
  let depth = 0;
  let quote = "";
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
    } else if (depth === 0 && (c === '"' || c === "'")) quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/**
 * R-40 (rencana 9.1, lab CLS paling banyak 0,1): setiap <img> dan <video> membawa width dan height, supaya ruangnya
 * dicadangkan sebelum berkas tiba. Gerbang akhir gelombang 7 menemukan dua elemen tanpa dimensi dan kepala kuitansi
 * yang bergeser 68px karena kotak logo berubah saat gambar dimuat.
 */
describe("dimensi media (R-40)", () => {
  it("setiap <img> dan <video> JSX memiliki width dan height", () => {
    const missing: string[] = [];
    let found = 0;
    for (const f of FILES) {
      for (const m of f.text.matchAll(/<(img|video)\b/g)) {
        found++;
        const tag = openingTag(f.text, m.index ?? 0);
        if (!/\swidth=/.test(tag) || !/\sheight=/.test(tag)) missing.push(`${f.rel}: <${m[1]}>`);
      }
    }
    expect(found).toBeGreaterThanOrEqual(8);
    expect(missing).toEqual([]);
  });

  it("logo unggahan kuitansi memakai kotak tetap, bukan w-auto", () => {
    const logo = FILES.find((f) => f.rel === "components/brand/brand-logo.tsx")!.text;
    const a5 = /"receipt-a5":\s*"([^"]*)"/.exec(logo.slice(logo.indexOf("const IMG_CLASS")))?.[1] ?? "";
    expect(a5).toMatch(/\bw-28\b/);
    expect(a5).toMatch(/\bh-16\b/);
    expect(a5).not.toMatch(/\bw-auto\b/);
  });
});

/**
 * Bilah filter yang baru dipasang setelah data tiba mendorong daftar turun (di /staff 169px, CLS lab 0,137 di 360px).
 * FilterBar selalu dirender; yang berubah hanya angka hasilnya.
 */
describe("FilterBar tidak dipasang bersyarat (R-40)", () => {
  it("tidak ada <FilterBar> yang dibungkus && atau ternary", () => {
    const conditional: string[] = [];
    let found = 0;
    for (const f of FILES) {
      const lines = f.text.split("\n");
      lines.forEach((line, i) => {
        const at = line.indexOf("<FilterBar");
        if (at < 0) return;
        found++;
        const before = `${lines[i - 1] ?? ""} ${line.slice(0, at)}`.trimEnd();
        if (/(&&|\?|:)\s*\(?$/.test(before)) conditional.push(`${f.rel}:${i + 1}`);
      });
    }
    expect(found).toBeGreaterThanOrEqual(20);
    expect(conditional).toEqual([]);
  });
});
