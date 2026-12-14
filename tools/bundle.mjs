#!/usr/bin/env node
/**
 * Bundler produksi untuk app server OMVI (apps/api, nanti apps/worker / poller).
 *
 * Hasilnya file ESM mandiri (.mjs) yang cukup dijalankan dengan `node`, tanpa node_modules:
 * import tanpa ekstensi, paket workspace (@omvi/*) yang mengekspor file .ts, dan semua
 * dependensi npm ikut dibundel. Yang dibiarkan eksternal hanya modul bawaan Node dan modul
 * opsional/native yang memang tidak dipasang (mis. pg-native, hanya di-require bila dipakai).
 *
 * Pemakaian (dijalankan dari folder app, lewat skrip "build" di package.json):
 *   node ../../tools/bundle.mjs [opsi] <entry>[=<nama>] ...
 *
 *   <entry>                  file TypeScript; nama output = nama file (src/index.ts -> dist/index.mjs)
 *   <nama>=<entry>           nama output eksplisit
 *   --outdir <dir>           folder hasil (default: dist). Dikosongkan dulu sebelum build.
 *   --external <modul>       jangan dibundel (boleh berulang), untuk modul native/opsional
 *   --copy <sumber>=<tujuan> salin file/folder ke dalam outdir (boleh berulang)
 *
 * Menambah app server baru (mis. apps/worker), cukup di package.json app tersebut:
 *   "build": "node ../../tools/bundle.mjs src/index.ts",
 *   "start": "node --enable-source-maps dist/index.mjs"
 * Image Docker (infra/docker/Dockerfile) otomatis ikut menyalin apps/<nama>/dist.
 */
import { existsSync } from "node:fs";
import { cp, rm, stat } from "node:fs/promises";
import { isBuiltin } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import * as esbuild from "esbuild";

/** Modul opsional yang tidak dipasang dan hanya di-require secara malas oleh dependensi. */
const DEFAULT_EXTERNALS = ["pg-native"];

/**
 * Dependensi CommonJS (mis. pg) memanggil require() untuk modul bawaan Node. Di output ESM
 * fungsi itu tidak ada, jadi disediakan lewat createRequire.
 */
const REQUIRE_SHIM = [
  'import { createRequire as __omviCreateRequire } from "node:module";',
  "const require = __omviCreateRequire(import.meta.url);",
].join("\n");

function fail(message) {
  console.error(`bundle: ${message}`);
  process.exit(1);
}

/** "@scope/nama/sub" -> "@scope/nama", "nama/sub" -> "nama". */
function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Apakah paket terpasang & bisa dijangkau dari file pengimpor (cari node_modules ke atas). */
function isInstalled(specifier, fromFile) {
  const name = packageName(specifier);
  for (let dir = path.dirname(path.resolve(fromFile)); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "node_modules", name, "package.json"))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

function parseEntry(arg) {
  const eq = arg.indexOf("=");
  const file = eq === -1 ? arg : arg.slice(eq + 1);
  const name = eq === -1 ? path.basename(file).replace(/\.[cm]?[jt]sx?$/, "") : arg.slice(0, eq);
  if (!name || !file) fail(`entry tidak valid: "${arg}"`);
  return { name, file };
}

function parseCopy(arg) {
  const eq = arg.indexOf("=");
  if (eq <= 0 || eq === arg.length - 1) fail(`--copy harus berformat <sumber>=<tujuan>: "${arg}"`);
  return { from: arg.slice(0, eq), to: arg.slice(eq + 1) };
}

/** Cegah `--outdir .` / `--outdir ..` menghapus folder app atau induknya. */
function assertSafeOutdir(outdir) {
  const cwd = process.cwd();
  const rel = path.relative(outdir, cwd);
  const outdirIsCwdOrAncestor = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  if (outdirIsCwdOrAncestor || outdir === path.parse(outdir).root) {
    fail(`--outdir tidak boleh folder kerja atau induknya: ${outdir}`);
  }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    outdir: { type: "string", default: "dist" },
    external: { type: "string", multiple: true, default: [] },
    copy: { type: "string", multiple: true, default: [] },
  },
});

const entries = positionals.map(parseEntry);
if (entries.length === 0) fail("minimal satu entry, mis. `node ../../tools/bundle.mjs src/index.ts`");
const duplicate = entries.find((e, i) => entries.findIndex((x) => x.name === e.name) !== i);
if (duplicate) fail(`nama output ganda: ${duplicate.name}`);

const outdir = path.resolve(values.outdir);
assertSafeOutdir(outdir);
const externals = [...new Set([...DEFAULT_EXTERNALS, ...values.external])];
const copies = values.copy.map(parseCopy);

const started = performance.now();
await rm(outdir, { recursive: true, force: true });

const result = await esbuild.build({
  entryPoints: entries.map((e) => ({ in: e.file, out: e.name })),
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: externals,
  banner: { js: REQUIRE_SHIM },
  // Modul CommonJS (mis. ssh2 untuk OLT) memakai __dirname/__filename yang tidak ada di ESM;
  // diganti nilai setara dari import.meta (Node 24) supaya bundel tidak gagal saat dimuat.
  define: { __dirname: "import.meta.dirname", __filename: "import.meta.filename" },
  // Peta sumber untuk stack trace yang terbaca (node --enable-source-maps), tanpa isi source
  sourcemap: "linked",
  sourcesContent: false,
  keepNames: true,
  charset: "utf8",
  metafile: true,
  logLevel: "warning",
});

// Selain modul bawaan Node & daftar --external, esbuild hanya meninggalkan import yang tidak
// bisa di-resolve dan berada di dalam try/catch, yaitu dependensi opsional yang tidak dipasang
// (mis. @opentelemetry/api di better-auth; tanpa itu dipakai versi no-op). Paket yang TERPASANG
// tapi tidak ikut dibundel berarti bundle tidak mandiri dan akan gagal di image produksi.
const leaked = [];
const optional = new Set();
for (const [file, input] of Object.entries(result.metafile.inputs)) {
  for (const imp of input.imports) {
    // "<runtime>" = helper internal esbuild (__commonJS, __name, ...), bukan modul sungguhan
    if (!imp.external || imp.path === "<runtime>" || isBuiltin(imp.path)) continue;
    if (externals.includes(packageName(imp.path))) continue;
    const specifier = imp.original ?? imp.path;
    if (isInstalled(specifier, file)) leaked.push(`${file} -> ${specifier}`);
    else optional.add(packageName(specifier));
  }
}
if (leaked.length) fail(`paket terpasang tidak ikut dibundel:\n  ${leaked.join("\n  ")}`);

for (const { from, to } of copies) {
  const target = path.resolve(outdir, to);
  if (path.relative(outdir, target).startsWith("..")) fail(`tujuan --copy harus di dalam outdir: ${to}`);
  await cp(path.resolve(from), target, { recursive: true });
}

const lines = [];
for (const file of Object.keys(result.metafile.outputs).filter((f) => f.endsWith(".mjs"))) {
  const { size } = await stat(file);
  lines.push(`  ${path.relative(process.cwd(), file).replaceAll("\\", "/")}  ${(size / 1024).toFixed(0)} KB`);
}
const ms = Math.round(performance.now() - started);
console.log(`Bundel selesai dalam ${ms} ms (eksternal: ${externals.join(", ")}):\n${lines.join("\n")}`);
for (const { to } of copies) console.log(`  + ${to} disalin`);
if (optional.size) console.log(`  Dependensi opsional tidak terpasang (dimuat dalam try/catch): ${[...optional].join(", ")}`);
