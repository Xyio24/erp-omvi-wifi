#!/usr/bin/env node
/**
 * Uji pembaruan PWA teknisi (rencana redesain 9.1 "PWA update"). Build LAMA disajikan di port yang diberikan pada
 * /teknisi; setelah service worker aktif dan ada draf serta antrean kirim di IndexedDB, yang disajikan diganti dengan
 * build BARU. Lalu diperiksa:
 *   1. banner "Versi baru tersedia" muncul;
 *   2. tombol "Perbarui" memuat ulang halaman dengan berkas CSS baru (hash berbeda, sama dengan index.html build baru);
 *   3. draf dan antrean kirim di IndexedDB tetap ada;
 *   4. chunk lazy /finance termuat tanpa galat (200, tanpa "Failed to fetch dynamically imported module").
 *
 *   node tools/qa/pwa-update.mjs --old-dist <dist lama> --new-dist <dist baru> --api http://127.0.0.1:<port api> \
 *        --creds <creds.json> --port <port web uji> --out <folder di luar repo> [--api-origin http://localhost:<port web API>]
 *   node tools/qa/pwa-update.mjs ... --simulate-new     (membuat "build baru" tiruan dari build lama: hanya untuk uji alat ini)
 *
 * Build dibuat dengan `corepack pnpm --filter @omvi/web build` (keluaran apps/web/dist). Server sementara hanya melayani
 * berkas statis dan meneruskan /api ke API uji; berhenti saat skrip selesai. --api-origin adalah asal web yang
 * diizinkan API (WEB_ORIGIN), dipakai untuk menulis ulang header Origin.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { assertAllowedBase, fail, readArgs, readCreds } from "./lib/config.mjs";
import { createDistServer } from "./lib/serve.mjs";

const args = readArgs({ "old-dist": { type: "string" }, "new-dist": { type: "string" }, api: { type: "string" }, port: { type: "string" }, "api-origin": { type: "string" }, "simulate-new": { type: "boolean", default: false }, "no-fail": { type: "boolean", default: false } });
if (!args["old-dist"] || !args.api || !args.port) fail("Wajib: --old-dist <dir> --api <url> --port <port> (dan --new-dist <dir> atau --simulate-new)");
if (!args["new-dist"] && !args["simulate-new"]) fail("Wajib: --new-dist <dir> atau --simulate-new");
const seed = readCreds(args.creds);
const PORT = Number(args.port);
const WEB = assertAllowedBase(`http://127.0.0.1:${PORT}`);
const API = new URL(args.api);
if (!["127.0.0.1", "localhost"].includes(API.hostname)) fail("--api harus localhost atau 127.0.0.1");
const OUT = resolve(args.out ?? "qa-out/pwa");
mkdirSync(OUT, { recursive: true });
const OLD = resolve(args["old-dist"]);
let NEW = args["new-dist"] ? resolve(args["new-dist"]) : null;
for (const d of [OLD, NEW].filter(Boolean)) if (!existsSync(join(d, "index.html"))) fail(`Bukan folder build (index.html tidak ada): ${d}`);

/** Nama berkas CSS utama (styles-*.css) sebuah build. */
const mainCss = (dir) => readdirSync(join(dir, "assets")).find((f) => /^styles-.*\.css$/.test(f)) ?? null;

/** Build baru tiruan: salin build lama, ubah isi CSS (nama berkas ikut berubah) dan sw.js. Hanya untuk menguji alat ini. */
function simulateNew() {
  const dir = join(OUT, "dist-baru-tiruan");
  rmSync(dir, { recursive: true, force: true });
  cpSync(OLD, dir, { recursive: true });
  const assets = join(dir, "assets");
  const css = mainCss(dir);
  if (!css) fail("Tidak ada berkas CSS utama (styles-*.css) di build lama");
  const renamed = css.replace(/-[A-Za-z0-9_-]+(\.css)$/, "-TIRUAN01$1");
  writeFileSync(join(assets, renamed), `${readFileSync(join(assets, css), "utf8")}\n/* build tiruan */`);
  rmSync(join(assets, css));
  // Stylesheet dipasang oleh modul JS (bukan tag di index.html): acuannya diganti di semua berkas yang memuatnya.
  for (const f of readdirSync(assets).filter((n) => n.endsWith(".js"))) {
    const text = readFileSync(join(assets, f), "utf8");
    if (text.includes(css)) writeFileSync(join(assets, f), text.replaceAll(css, renamed));
  }
  writeFileSync(join(dir, "index.html"), readFileSync(join(dir, "index.html"), "utf8").replaceAll(css, renamed));
  // sw.js membawa daftar berkas dan nama cache berawalan hash isi build: keduanya ikut diubah supaya pemasangan SW baru
  // memuat ulang index.html dari server, bukan dari cache lama.
  const sw = readFileSync(join(dir, "sw.js"), "utf8").replaceAll(css, renamed).replace(/(\$\{\w+\}-)[0-9a-f]{12}(`)/, "$1tiruan000001$2");
  writeFileSync(join(dir, "sw.js"), `${sw}\n/* build tiruan */`);
  return dir;
}
if (args["simulate-new"]) NEW = simulateNew();

const cssOf = (dir) => mainCss(dir);
let root = OLD;
const server = createDistServer({ root: () => root, api: args.api, apiOrigin: args["api-origin"], port: PORT, noStoreAssets: Boolean(args["simulate-new"]) });
await server.listen();

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "ok" : "!!"} ${name}${detail ? `: ${detail}` : ""}`);
};

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "id-ID", serviceWorkers: "allow" });
  const login = await context.request.post(`${WEB}/api/auth/sign-in/email`, { data: seed.credentials.teknisi, headers: { origin: WEB } });
  if (!login.ok()) fail(`Login teknisi gagal: ${login.status()}`);
  const page = await context.newPage();
  const pageErrors = [];
  const chunkErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  page.on("console", (m) => m.type() === "error" && /dynamically imported module|Failed to fetch/i.test(m.text()) && chunkErrors.push(m.text().slice(0, 160)));

  // 1) Build lama: service worker aktif dan mengendalikan halaman
  await page.goto(`${WEB}/teknisi`, { waitUntil: "load" });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active?.state === "activated", null, { timeout: 30_000 });
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 15_000 });
  const oldCss = await page.evaluate(() => ([...document.querySelectorAll("link[rel=stylesheet]")].map((l) => l.getAttribute("href") ?? "").find((h) => /\/styles-/.test(h)) ?? ""));
  check("build lama aktif dan dikendalikan service worker", Boolean(oldCss), oldCss);

  // 2) Data lokal: draf dan antrean kirim berstatus "failed" (tidak dikirim ulang otomatis)
  await page.evaluate(
    () =>
      new Promise((ok, bad) => {
        const req = indexedDB.open("omvi-teknisi");
        req.onerror = () => bad(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(["drafts", "outbox"], "readwrite");
          tx.objectStore("drafts").put({ woId: "qa-wo", baseUpdatedAt: null, submission: { notes: "draf uji QA" }, savedAt: Date.now() }, "qa-draft");
          tx.objectStore("outbox").put(
            { id: "qa-outbox", seq: 9999, woId: "qa-wo", woCode: "QA-0001", op: { type: "save", submission: { notes: "antrean uji QA" } }, idempotencyKey: "qa-pwa-update-0001", status: "failed", attempts: 1, nextAttemptAt: 0, lastError: "uji QA", createdAt: Date.now() },
            "qa-outbox",
          );
          tx.oncomplete = () => ok(null);
          tx.onerror = () => bad(tx.error);
        };
      }),
  );

  // 3) Ganti build yang disajikan, minta pembaruan service worker
  root = NEW;
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  const banner = page.getByText("Versi baru tersedia");
  let bannerShown = false;
  try {
    await banner.waitFor({ state: "visible", timeout: 20_000 });
    bannerShown = true;
  } catch {
    // dilaporkan di bawah
  }
  check('banner "Versi baru tersedia" muncul setelah build diganti', bannerShown);

  if (bannerShown) {
    await Promise.all([page.waitForNavigation({ waitUntil: "load", timeout: 20_000 }).catch(() => null), page.getByRole("button", { name: "Perbarui" }).click()]);
    await page.waitForLoadState("load");
    const newCss = await page.evaluate(() => ([...document.querySelectorAll("link[rel=stylesheet]")].map((l) => l.getAttribute("href") ?? "").find((h) => /\/styles-/.test(h)) ?? ""));
    const expected = cssOf(NEW);
    check('"Perbarui" memuat CSS build baru', Boolean(expected) && newCss.endsWith(expected) && newCss !== oldCss, `${oldCss} menjadi ${newCss}`);
  } else {
    check('"Perbarui" memuat CSS build baru', false, "banner tidak muncul");
  }

  // 4) Draf dan antrean selamat
  const kept = await page.evaluate(
    () =>
      new Promise((ok) => {
        const req = indexedDB.open("omvi-teknisi");
        req.onerror = () => ok({ draft: false, outbox: false });
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(["drafts", "outbox"], "readonly");
          const d = tx.objectStore("drafts").get("qa-draft");
          const o = tx.objectStore("outbox").get("qa-outbox");
          tx.oncomplete = () => ok({ draft: Boolean(d.result), outbox: Boolean(o.result) });
        };
      }),
  );
  check("draf dan antrean kirim selamat setelah pembaruan", kept.draft && kept.outbox, JSON.stringify(kept));

  // 5) Chunk lazy /finance termuat (sesi teknisi: halaman menampilkan akses ditolak, chunk tetap diunduh)
  const chunkResponses = [];
  page.on("response", (r) => /\/assets\/.*\.js/.test(r.url()) && chunkResponses.push(r.status()));
  await page.goto(`${WEB}/finance`, { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(800);
  const okChunks = chunkResponses.length > 0 && chunkResponses.every((s) => s === 200);
  check("chunk lazy /finance termuat tanpa galat", okChunks && chunkErrors.length === 0, `${chunkResponses.length} berkas JS, status ${[...new Set(chunkResponses)].join(",")}${chunkErrors.length ? `, galat: ${chunkErrors[0]}` : ""}`);
  check("tidak ada galat halaman (pageerror)", pageErrors.length === 0, pageErrors[0] ?? "");

  // Bersihkan: lepas service worker dan data uji supaya tidak tersisa di profil browser
  await page.evaluate(async () => {
    for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    for (const k of await caches.keys()) await caches.delete(k);
    indexedDB.deleteDatabase("omvi-teknisi");
  });
} finally {
  await browser.close();
  await server.close();
}

const lines = ["# Uji pembaruan PWA", "", args["simulate-new"] ? "Build baru: TIRUAN (uji alat; bukan build rilis)." : `Build baru: ${NEW}`, `Build lama: ${OLD}`, "", "| Pemeriksaan | Hasil | Catatan |", "| --- | --- | --- |", ...checks.map((c) => `| ${c.name} | ${c.ok ? "lulus" : "GAGAL"} | ${c.detail.replace(/\|/g, "/")} |`), "", "Pemasangan PWA ke layar utama dan pembaruan di perangkat sungguhan: belum diverifikasi di perangkat."];
writeFileSync(join(OUT, "pwa-update-report.md"), lines.join("\n"));
process.exit(checks.some((c) => !c.ok) && !args["no-fail"] ? 1 : 0);
