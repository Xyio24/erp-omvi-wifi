import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const PKG = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e !== "vendor") out.push(...sourceFiles(p));
    } else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

/**
 * Menu Impor Data mengirim berkas .xlsx apa adanya ke server; membacanya (unzip, parse XML) terjadi di proses terpisah
 * di API. Web yang ikut membaca berkas akan menambah bobot bundel dan membuka jalur parse di peramban yang tidak diuji.
 */
describe("web tidak membaca berkas spreadsheet sendiri", () => {
  const FORBIDDEN = ["@omvi/sheet-import", "read-excel-file", "fflate", "xlsx", "exceljs", "jszip", "sheetjs"];

  it("tidak ada impor pustaka pembaca spreadsheet di kode web", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const spec = m[1]!;
        if (FORBIDDEN.some((f) => spec === f || spec.startsWith(`${f}/`))) offenders.push(`${relative(SRC, file)} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("paket web tidak bergantung pada pustaka pembaca spreadsheet", () => {
    const deps = Object.keys({ ...PKG.dependencies, ...PKG.devDependencies });
    expect(deps.filter((d) => FORBIDDEN.includes(d))).toEqual([]);
  });
});

/** Hasil impor dan berkas tidak boleh menetap di peramban: tidak ada penyimpanan lokal atau cache untuk menu ini. */
describe("menu Impor Data tidak menyimpan apa pun di peramban", () => {
  const files = sourceFiles(SRC).filter((f) => /impor-data|sheet-import-api/.test(relative(SRC, f).replace(/\\/g, "/")) && !/\.test\.tsx?$/.test(f) && !/fixtures\.ts$/.test(f));

  it("menemukan berkas menu (uji ini tidak kosong)", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  it("tanpa localStorage, sessionStorage, indexedDB, cache API, atau penyimpanan query persisten", () => {
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (/localStorage|sessionStorage|indexedDB|caches\.|persistQueryClient|createSyncStoragePersister/.test(text)) offenders.push(relative(SRC, f));
    }
    expect(offenders).toEqual([]);
  });
});
