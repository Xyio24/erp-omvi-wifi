/**
 * Plugin Vite: setelah build, bundel sw/sw.ts (esbuild) menjadi dist/sw.js dengan daftar precache dari
 * isi dist dan ID build (hash nama+ukuran file) sehingga setiap rilis punya cache shell sendiri.
 */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Plugin } from "vite";
import { precacheList } from "../src/pwa/sw-policy";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

export function serviceWorkerPlugin(): Plugin {
  let outDir = "dist";
  let root = process.cwd();
  return {
    name: "omvi-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      root = config.root;
    },
    async closeBundle() {
      const files = walk(outDir).map((f) => relative(outDir, f).replace(/\\/g, "/"));
      const list = precacheList(files);
      const id = createHash("sha256")
        .update(list.map((f) => `${f}:${statSync(join(outDir, f)).size}`).join("|"))
        .digest("hex")
        .slice(0, 12);
      await build({
        entryPoints: [resolve(root, "sw/sw.ts")],
        outfile: join(outDir, "sw.js"),
        bundle: true,
        format: "iife",
        target: "es2022",
        minify: true,
        sourcemap: false,
        legalComments: "none",
        define: { __PRECACHE__: JSON.stringify(list), __BUILD_ID__: JSON.stringify(id) },
        logLevel: "warning",
      });
    },
  };
}
