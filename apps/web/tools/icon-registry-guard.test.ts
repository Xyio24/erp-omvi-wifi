import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ICON_RELEVANCE } from "../src/components/ui/icons";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (e !== "vendor") out.push(...sourceFiles(p));
    } else if (/\.(ts|tsx)$/.test(e) && !/\.test\.tsx?$/.test(e)) out.push(p);
  }
  return out;
}

/** Nama ekspor lucide-react yang diimpor tiap berkas (sebelum "as"), tanpa tipe. */
function lucideImports(): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const f of sourceFiles(SRC)) {
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']lucide-react["']/g)) {
      for (const part of m[1]!.split(",")) {
        const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim();
        if (!name || name === "LucideIcon" || name === "LucideProps") continue;
        const rel = relative(SRC, f).replace(/\\/g, "/");
        used.set(name, [...(used.get(name) ?? []), rel]);
      }
    }
  }
  return used;
}

/**
 * R-04 (rencana 7.4): setiap ikon yang dipertahankan punya satu baris alasan relevansi di ui/icons.ts: ikon menu di
 * NAV_ICONS, sisanya di ICON_RELEVANCE. Nama alias lama dinormalkan: TriangleAlert, CircleCheck, CircleX.
 */
describe("registri ikon (R-04)", () => {
  const used = lucideImports();
  const navNames = new Set(
    [...used.entries()].filter(([, files]) => files.includes("components/ui/icons.ts")).map(([name]) => name),
  );
  const registered = new Set(Object.keys(ICON_RELEVANCE));

  it("menemukan impor lucide-react (uji ini tidak kosong)", () => {
    expect(used.size).toBeGreaterThan(100);
    expect(navNames.size).toBeGreaterThanOrEqual(25);
  });

  it("setiap ikon yang dipakai terdaftar di menu atau di ICON_RELEVANCE", () => {
    const missing = [...used.keys()].filter((n) => !navNames.has(n) && !registered.has(n)).sort();
    expect(missing).toEqual([]);
  });

  it("tidak ada baris registri tanpa pemakai", () => {
    const stale = [...registered].filter((n) => !used.has(n)).sort();
    expect(stale).toEqual([]);
  });

  it("ikon menu tidak didaftarkan dua kali", () => {
    expect([...registered].filter((n) => navNames.has(n))).toEqual([]);
  });

  it("setiap alasan satu kalimat berakhir titik", () => {
    for (const [name, why] of Object.entries(ICON_RELEVANCE)) {
      expect(why.length, name).toBeGreaterThan(8);
      expect(why.endsWith("."), name).toBe(true);
    }
  });

  it("tidak ada nama alias lama", () => {
    for (const alias of ["AlertTriangle", "CheckCircle2", "XCircle"]) expect(used.has(alias), alias).toBe(false);
  });
});
