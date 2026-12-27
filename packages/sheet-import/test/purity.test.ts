/**
 * Barrel @omvi/sheet-import harus murni: tidak menyentuh environment, konsol, proses, sistem berkas, atau pembaca
 * xlsx. Yang berurusan dengan sistem hanya ada di subpath ./node, ./parse, dan ./testing.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

const FORBIDDEN: [RegExp, string][] = [
  [/process\.env/, "process.env"],
  [/process\.exit/, "process.exit"],
  [/process\.loadEnvFile/, "process.loadEnvFile"],
  [/\bconsole\./, "console"],
  [/from "node:(fs|path|os|child_process|worker_threads|url)(\/[a-z]+)?"/, "modul sistem node"],
  [/from "read-excel-file/, "read-excel-file"],
  [/from "fflate"/, "fflate"],
];

function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [`${base}.ts`, resolve(base, "index.ts")]) if (existsSync(candidate)) return candidate;
  return null;
}

function closure(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:from|import\()\s*"(\.[^"]+)"/g)) {
      const next = resolveImport(file, m[1]!);
      if (next) queue.push(next);
    }
  }
  return [...seen];
}

describe("barrel @omvi/sheet-import murni", () => {
  const files = closure(resolve(SRC, "index.ts"));

  it("menjangkau kode inti tetapi tidak parse, node, atau testing", () => {
    const rel = files.map((f) => f.slice(SRC.length).replace(/\\/g, "/"));
    expect(rel).toContain("run.ts");
    expect(rel).toContain("topology/apply.ts");
    expect(rel).not.toContain("parse.ts");
    expect(rel).not.toContain("node.ts");
    expect(rel.some((f) => f.startsWith("testing/"))).toBe(false);
  });

  it("tidak memakai API sistem di berkas mana pun yang terjangkau", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8")
        // komentar tidak dihitung
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      for (const [re, label] of FORBIDDEN) if (re.test(text)) offenders.push(`${file.slice(SRC.length)}: ${label}`);
    }
    expect(offenders).toEqual([]);
  });
});
