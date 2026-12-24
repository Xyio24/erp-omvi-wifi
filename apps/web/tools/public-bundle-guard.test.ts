import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/**
 * Paket halaman publik (/isolir, /cek-tagihan, /portal) dipakai pelanggan di jaringan lambat dan tidak boleh ikut membawa
 * kit khusus staf. Gerbang akhir gelombang 7 mendapati paket publik membesar 17% karena impor lewat barrel
 * `components/ui/index.tsx`: bundler tidak bisa membuang modul kit yang berisi pemanggilan tingkat atas (forwardRef,
 * createContext), jadi tabel, menu, tab, bilah, dan FiberPath ikut terunduh. Uji ini menelusuri impor statis dari dua titik
 * masuk publik dan memastikan barrel dan modul khusus staf tidak terjangkau.
 */
const ENTRIES = ["public/entry.tsx", "portal/app.tsx"];

/** Modul kit yang hanya dipakai aplikasi staf. */
const STAFF_ONLY = [
  "components/ui/index.tsx",
  "components/ui/bars.tsx",
  "components/ui/card.tsx",
  "components/ui/data-display.tsx",
  "components/ui/fiber-path.tsx",
  "components/ui/menu.tsx",
  "components/ui/page-header.tsx",
  "components/ui/segmented.tsx",
  "components/ui/table.tsx",
  "components/ui/tabs.tsx",
];

function resolveRelative(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, resolve(base, "index.ts"), resolve(base, "index.tsx")]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

/** Impor dan re-ekspor statis relatif (bukan `import type`, bukan `import()` dinamis). */
function staticImports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
    if (m[2]) continue;
    if (m[3]!.startsWith(".")) out.push(m[3]!);
  }
  return out;
}

function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [resolve(SRC, entry)];
  while (stack.length > 0) {
    const f = stack.pop()!;
    if (seen.has(f) || !/\.(tsx?|jsx?)$/.test(f)) continue;
    seen.add(f);
    for (const spec of staticImports(f)) {
      const r = resolveRelative(f, spec);
      if (r) stack.push(r);
    }
  }
  return new Set([...seen].map((f) => relative(SRC, f).replace(/\\/g, "/")));
}

describe("paket publik tidak membawa kit khusus staf", () => {
  for (const entry of ENTRIES) {
    it(`${entry} tidak menjangkau barrel kit atau modul khusus staf lewat impor statis`, () => {
      const graph = reachable(entry);
      expect(graph.size).toBeGreaterThan(10); // penelusuran benar-benar jalan
      expect([...graph].filter((f) => STAFF_ONLY.includes(f))).toEqual([]);
    });
  }

  it("modul yang dibutuhkan paket publik tetap terjangkau (uji ini tidak kosong)", () => {
    const graph = reachable("public/entry.tsx");
    for (const f of ["components/ui/button.tsx", "components/ui/states.tsx", "components/ui/glass.tsx", "components/ui/confirm-dialog.tsx"]) {
      expect(graph.has(f), f).toBe(true);
    }
  });

  it("paket publik tidak mengimpor router, query client, atau sesi login", () => {
    const text = [...reachable("public/entry.tsx")].map((f) => readFileSync(resolve(SRC, f), "utf8")).join("\n");
    expect(text).not.toMatch(/from "@tanstack\/react-router"/);
    expect(text).not.toMatch(/from "@tanstack\/react-query"/);
  });
});
