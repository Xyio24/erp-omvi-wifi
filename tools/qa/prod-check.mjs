#!/usr/bin/env node
/**
 * Pemeriksaan build produksi: service worker terdaftar, halaman publik tidak memuat bundel aplikasi staf, ukuran JS dan
 * CSS (byte) yang diunduh per rute dengan cache kosong, dan (dengan --baseline) jalur publik tidak membesar lebih dari 5%.
 * Disajikan dengan `node tools/qa/serve-dist.mjs` atau `vite preview` (tidak boleh port 3000, 3100, 5173 atau port gelombang lain):
 *
 *   corepack pnpm --filter @omvi/web build
 *   node tools/qa/serve-dist.mjs --dist apps/web/dist --port <port> --api http://127.0.0.1:<port api> --api-origin <WEB_ORIGIN API>
 *   node tools/qa/prod-check.mjs --base http://localhost:<port> --creds <qa-credentials.json> --out <folder> [--baseline <prod-check.json sebelumnya>]
 *
 * Bila --baseline diberikan: JS atau CSS jalur publik (/login, /isolir, /cek-tagihan, /portal) yang naik lebih dari 5%
 * dibanding baseline dilaporkan GAGAL dan kode keluar 1. Ukuran CSS dicatat dalam byte untuk docs/performa.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { assertAllowedBase, fail, readArgs } from "./lib/config.mjs";

const args = readArgs({ baseline: { type: "string" } });
if (!args.base) fail("Wajib: --base <url> (tidak ada bawaan; pakai port yang ditugaskan)");
if (!args.creds) fail("Wajib: --creds <qa-credentials.json>");
const BASE = assertAllowedBase(args.base);
const creds = JSON.parse(readFileSync(args.creds, "utf8")).credentials;
args.out ??= "qa-out";
mkdirSync(args.out, { recursive: true });

const kb = (n) => `${(n / 1024).toFixed(0)} kB`;

/** Muat satu halaman dengan cache kosong dan catat semua berkas JS/CSS yang diunduh. */
async function measure(context, path) {
  const page = await context.newPage();
  const files = [];
  page.on("response", async (res) => {
    const u = new URL(res.url());
    if (u.origin !== new URL(BASE).origin || !/\.(js|mjs|css)$/.test(u.pathname)) return;
    const body = await res.body().catch(() => null);
    files.push({ file: u.pathname.replace("/assets/", ""), bytes: body ? body.length : 0 });
  });
  await page.goto(BASE + path, { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(500);
  await page.close();
  const js = files.filter((f) => f.file.endsWith(".js") || f.file.endsWith(".mjs"));
  return { path, js: js.reduce((a, f) => a + f.bytes, 0), css: files.filter((f) => f.file.endsWith(".css")).reduce((a, f) => a + f.bytes, 0), files };
}

const browser = await chromium.launch();
const report = { serviceWorker: null, public: [], staff: [] };
try {
  // 1. Halaman publik (tanpa sesi): tidak boleh memuat bundel staf (app-main) atau chart/peta
  const anon = await browser.newContext({ serviceWorkers: "block" });
  for (const p of ["/login", "/isolir", "/cek-tagihan", "/portal"]) {
    const m = await measure(anon, p);
    const heavy = m.files.filter((f) => /^(app-main|chart-impl|nodes|map)-/.test(f.file));
    report.public.push({ path: p, js: m.js, css: m.css, heavy: heavy.map((f) => f.file) });
  }
  await anon.close();

  // 2. Service worker (konteks yang mengizinkan SW)
  const swCtx = await browser.newContext({ serviceWorkers: "allow" });
  const login = await swCtx.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: creds.teknisi.email, password: creds.teknisi.password }, headers: { origin: BASE } });
  const page = await swCtx.newPage();
  await page.goto(`${BASE}/teknisi`, { waitUntil: "load" });
  const sw = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return { supported: false };
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 10_000))]);
    return reg ? { supported: true, scope: reg.scope, active: Boolean(reg.active), script: reg.active?.scriptURL ?? null } : { supported: true, ready: false };
  });
  report.serviceWorker = { loginOk: login.ok(), ...sw };
  const swRes = await swCtx.request.get(`${BASE}/sw.js`);
  report.serviceWorker.swStatus = swRes.status();
  report.serviceWorker.swCacheControl = swRes.headers()["cache-control"] ?? null;
  const manifest = await swCtx.request.get(`${BASE}/manifest.webmanifest`);
  report.serviceWorker.manifestStatus = manifest.status();
  await swCtx.close();

  // 3. Ukuran JS per rute staf (owner, cache kosong, tanpa SW)
  const owner = await browser.newContext({ serviceWorkers: "block" });
  await owner.request.post(`${BASE}/api/auth/sign-in/email`, { data: { email: creds.owner.email, password: creds.owner.password }, headers: { origin: BASE } });
  const routes = ["/", "/customers", "/work-orders", "/tickets", "/inbox", "/kasir", "/finance", "/inventory", "/laporan", "/topology", "/map", "/noc", "/noc/alarms", "/noc/acs", "/voucher-hotspot", "/settings", "/teknisi"];
  for (const r of routes) {
    const m = await measure(owner, r);
    report.staff.push({ path: r, js: m.js, css: m.css, top: [...m.files].sort((a, b) => b.bytes - a.bytes).slice(0, 3).map((f) => `${f.file} ${kb(f.bytes)}`) });
  }
  await owner.close();
} finally {
  await browser.close();
}

writeFileSync(join(args.out, "prod-check.json"), JSON.stringify(report, null, 2));
console.log("Service worker:", JSON.stringify(report.serviceWorker));
console.log("\nHalaman publik (JS dimuat, bundel berat yang ikut termuat):");
for (const p of report.public) console.log(`  ${p.path.padEnd(14)} JS ${kb(p.js).padStart(8)}  CSS ${kb(p.css).padStart(7)}  ${p.heavy.length ? "BERAT: " + p.heavy.join(", ") : "ok"}`);
console.log("\nRute staf (JS diunduh dengan cache kosong):");
for (const s of report.staff) console.log(`  ${s.path.padEnd(14)} JS ${kb(s.js).padStart(8)}  CSS ${kb(s.css).padStart(7)}  terbesar: ${s.top.join("; ")}`);

console.log("\nUkuran CSS (byte, cache kosong):");
for (const s of [...report.public, ...report.staff]) console.log(`  ${s.path.padEnd(14)} ${String(s.css).padStart(8)} B`);

// Gerbang akhir: jalur publik dalam 5% dari baseline (rencana 9.1 "Bundle")
if (args.baseline) {
  const before = JSON.parse(readFileSync(args.baseline, "utf8"));
  let failed = false;
  console.log("\nPerbandingan jalur publik dengan baseline (batas +5%):");
  for (const p of report.public) {
    const b = before.public.find((x) => x.path === p.path);
    if (!b) continue;
    for (const key of ["js", "css"]) {
      const delta = b[key] ? (p[key] - b[key]) / b[key] : 0;
      const bad = delta > 0.05;
      failed ||= bad;
      console.log(`  ${bad ? "GAGAL" : "ok   "} ${p.path.padEnd(14)} ${key.toUpperCase()} ${b[key]} B menjadi ${p[key]} B (${(delta * 100).toFixed(1)}%)`);
    }
  }
  if (failed) process.exit(1);
}
