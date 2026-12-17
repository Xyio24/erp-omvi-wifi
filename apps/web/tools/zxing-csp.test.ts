/** Penjaga CSP produksi (script-src 'self'): pustaka pemindai iPhone tidak boleh memakai eval, new Function, atau WebAssembly. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

describe("kecocokan dengan CSP produksi (script-src 'self')", () => {
  it("pustaka zxing tidak memakai eval, new Function, maupun WebAssembly", () => {
    const require = createRequire(import.meta.url);
    const root = dirname(require.resolve("@zxing/library/package.json"));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (full.endsWith(".js")) files.push(full);
      }
    };
    walk(join(root, "esm"));
    expect(files.length).toBeGreaterThan(50);
    const bad = files.filter((f) => /\beval\s*\(|new\s+Function\s*\(|WebAssembly\./.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });
});
