#!/usr/bin/env node
/**
 * Sajikan satu build web (hasil `corepack pnpm --filter @omvi/web build`) di port tertentu, dengan /api diteruskan
 * ke API uji. Berguna untuk gerbang akhir: build SEBELUM dan SESUDAH berjalan berdampingan (port berbeda) terhadap
 * satu API, tanpa `vite preview` (yang menolak dua preview untuk proyek yang sama).
 *
 *   node tools/qa/serve-dist.mjs --dist apps/web/dist --port <port> --api http://127.0.0.1:<port api> [--api-origin http://localhost:<WEB_ORIGIN API>]
 *
 * Berhenti dengan Ctrl+C atau saat proses dihentikan. Hanya mendengarkan 127.0.0.1.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertAllowedBase, fail, readArgs } from "./lib/config.mjs";
import { createDistServer } from "./lib/serve.mjs";

const args = readArgs({ dist: { type: "string" }, port: { type: "string" }, api: { type: "string" }, "api-origin": { type: "string" } });
if (!args.dist || !args.port || !args.api) fail("Wajib: --dist <folder> --port <port> --api <url>");
const port = Number(args.port);
assertAllowedBase(`http://127.0.0.1:${port}`);
const api = new URL(args.api);
if (!["127.0.0.1", "localhost"].includes(api.hostname)) fail("--api harus localhost atau 127.0.0.1");
const dist = resolve(args.dist);
if (!existsSync(join(dist, "index.html"))) fail(`Bukan folder build (index.html tidak ada): ${dist}`);

const server = createDistServer({ root: () => dist, api: args.api, apiOrigin: args["api-origin"], port });
await server.listen();
console.log(`Menyajikan ${dist} di http://127.0.0.1:${port} (API ${args.api})`);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close().then(() => process.exit(0)));
