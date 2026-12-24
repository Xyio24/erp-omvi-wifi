#!/usr/bin/env node
/**
 * Crawler QA tampilan OMVI ERP (rencana redesain 9.2). Mengunjungi setiap halaman per role dan viewport, menjalankan
 * pemeriksaan otomatis (overflow, axe, ukuran sentuh, kursor, fokus, reduced motion/transparency, state galat/kosong,
 * CLS lab, CSP produksi), mengambil screenshot dan, bila diminta, mengklik kontrol dengan aman dan mencatat efeknya.
 *
 * Pemakaian (API dan web harus sudah jalan di port tugas Anda; data dari apps/api/src/scripts/seed-qa.ts):
 *   node tools/qa/crawl.mjs --base http://localhost:5252 --creds <creds.json> --out <folder di luar repo> [opsi]
 *
 * --base wajib (tidak ada bawaan; port terlarang ditolak). Opsi lengkap dan contoh: docs/qa-tampilan.md.
 * Keluaran (di --out, JANGAN di-commit): <role>/<viewport>/<halaman>.png, results.json, ringkasan.md,
 * evidence.json dan evidence.md (mode --click=safe). Kode keluar 1 bila ada isu berat "fail".
 *
 * Playwright: `corepack pnpm exec playwright install chromium` sekali.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { basicChecks, cursorCheck, fullHeight, focusStop, glassCheck, motionCheck, pageFacts, scrollPaddingCheck, tapCheck } from "./lib/checks.mjs";
import { clickSafe } from "./lib/click.mjs";
import { ALL_ROLES, ALL_VIEWPORTS, VIEWPORTS, assertAllowedBase, csv, fail, readArgs, readCreds, slug } from "./lib/config.mjs";
import { isPageQuery, newContext, prepareClient, readProductionCsp } from "./lib/context.mjs";
import { buildPages, isTechnicianPath, pagesForRole } from "./lib/pages.mjs";
import { writeEvidence, writeSummary } from "./lib/report.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_CLOCK = "2026-12-18T10:00:00+07:00";

// Bentuk tanpa nilai (mis. `--clock`, `--focus`) dilengkapi bawaannya sebelum diurai
const BARE_DEFAULTS = { "--clock": "fixed", "--focus": "all", "--csp": "prod", "--click": "safe" };
const argv = process.argv.slice(2).map((a) => (a in BARE_DEFAULTS ? `${a}=${BARE_DEFAULTS[a]}` : a));
process.argv.splice(2, process.argv.length - 2, ...argv);

const args = readArgs({
  axe: { type: "boolean", default: false },
  tap: { type: "boolean", default: false },
  cursor: { type: "boolean", default: false },
  focus: { type: "string" },
  "reduced-motion": { type: "boolean", default: false },
  "reduced-transparency": { type: "boolean", default: false },
  glass: { type: "string" },
  clock: { type: "string" },
  "block-external": { type: "boolean", default: false },
  csp: { type: "string" },
  inject: { type: "string" },
  cls: { type: "boolean", default: false },
  fold: { type: "boolean", default: false },
  shots: { type: "string" },
  click: { type: "string" },
  "click-max": { type: "string" },
  dialogs: { type: "boolean", default: false },
  "cpu-throttle": { type: "string" },
  concurrency: { type: "string" },
  "stub-live": { type: "boolean", default: false },
  "stub-isolir": { type: "boolean", default: false },
  "no-fail": { type: "boolean", default: false },
  "no-public": { type: "boolean", default: false },
  "max-pages": { type: "string" },
  "idle-ms": { type: "string" },
});

if (!args.base) fail("Wajib: --base <url> (tidak ada bawaan; pakai port yang ditugaskan, bukan 3000/3100/5173).");
const BASE = assertAllowedBase(args.base);
const seed = readCreds(args.creds);
const OUT = resolve(args.out ?? "qa-out");
mkdirSync(OUT, { recursive: true });

const enumOf = (name, value, allowed) => {
  if (value !== undefined && !allowed.includes(value)) fail(`--${name} harus salah satu dari: ${allowed.join(", ")}`);
  return value;
};
const flags = {
  axe: args.axe,
  tap: args.tap,
  cursor: args.cursor,
  focus: enumOf("focus", args.focus, ["all"]),
  reducedMotion: args["reduced-motion"],
  reducedTransparency: args["reduced-transparency"],
  glass: enumOf("glass", args.glass, ["penuh", "ringan", "mati"]),
  clock: args.clock === undefined ? null : args.clock === "fixed" ? DEFAULT_CLOCK : args.clock,
  // --click=safe memicu tab luar (wa.me) dan tile peta: host luar selalu diblokir pada mode klik
  blockExternal: args["block-external"] || args.click !== undefined,
  csp: enumOf("csp", args.csp, ["prod"]),
  inject: enumOf("inject", args.inject, ["error", "empty"]),
  cls: args.cls,
  shots: args.fold ? "fold" : (enumOf("shots", args.shots, ["full", "fold", "both", "none"]) ?? "full"),
  click: enumOf("click", args.click, ["safe"]),
  clickMax: Number(args["click-max"] ?? 40),
  dialogs: args.dialogs,
  cpuThrottle: Number(args["cpu-throttle"] ?? 1),
  stubLive: args["stub-live"],
};
const csp = flags.csp ? readProductionCsp(REPO_ROOT) : null;
const concurrency = Math.max(1, Number(args.concurrency ?? 2));
/** Batas tunggu "jaringan tenang"; halaman dengan polling tidak pernah tenang, jadi batas pendek menghemat waktu. */
const IDLE_MS = Number(args["idle-ms"] ?? 8000);
const viewportNames = csv(args.viewports, ALL_VIEWPORTS).filter((v) => v in VIEWPORTS);
const only = csv(args.only);
const filt = (list) => (only.length ? list.filter((p) => only.some((o) => p === o || (o !== "/" && p.startsWith(o)))) : list);
const wantedRoles = csv(args.roles, [...ALL_ROLES, "publik", "portal"]);
const pages = buildPages(seed);

/** Stub jawaban GET untuk keadaan yang tidak bisa dicapai tanpa mengubah server (LIVE, isolir dari jaringan isolir). */
const stubData = { isolir: null };
function stubs(url) {
  if (flags.stubLive && url.pathname === "/api/system/device-modes") {
    return {
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ olts: [{ id: "qa-olt-1", name: "OLT Contoh (stub)", effectiveMode: "live" }], routers: [{ id: "qa-router-1", name: "Router Contoh (stub)", liveMode: true }], anyLive: true }),
    };
  }
  if (args["stub-isolir"] && stubData.isolir && url.pathname === "/api/public/isolir") {
    return { status: 200, contentType: "application/json", headers: { "cache-control": "no-store" }, body: JSON.stringify(stubData.isolir) };
  }
  return null;
}

/** Ambil bentuk tagihan nyata dari /api/public/cek-tagihan untuk pelanggan Isolir, lalu jadikan jawaban /isolir "dikenali". */
async function prepareIsolirStub(browser) {
  const sub = seed.subscriptions?.["Isolir"];
  if (!sub?.code || !seed.phones?.["Isolir"]) return;
  const ctx = await browser.newContext();
  try {
    const res = await ctx.request.post(`${BASE}/api/public/cek-tagihan`, { data: { customerCode: sub.code, phoneLast4: String(seed.phones["Isolir"]).slice(-4) }, headers: { origin: BASE } });
    if (!res.ok()) return;
    const bill = await res.json();
    const plain = await (await ctx.request.get(`${BASE}/api/public/isolir`)).json();
    stubData.isolir = { ...plain, ...bill, recognized: true, customer: bill.customer ?? { name: "Pelanggan C***", code: sub.code }, services: bill.services ?? [] };
  } finally {
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------
// Kunjungan satu halaman
// ---------------------------------------------------------------------------
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
let AxeBuilder = null;

async function runAxe(page) {
  AxeBuilder ??= (await import("@axe-core/playwright")).AxeBuilder;
  const res = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  const issues = [];
  for (const v of res.violations) {
    const sev = v.impact === "serious" || v.impact === "critical" ? "fail" : "warn";
    issues.push({ kind: `axe:${v.id}`, severity: sev, impact: v.impact, count: v.nodes.length, detail: `${v.help} (${v.nodes.length} node; ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")})`.slice(0, 400) });
  }
  for (const v of res.incomplete) {
    issues.push({ kind: `axe-incomplete:${v.id}`, severity: "info", count: v.nodes.length, detail: `${v.help} (${v.nodes.length} node; ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")})`.slice(0, 300) });
  }
  return issues;
}

/** Tab hingga 60 kali dari awal halaman dan periksa cincin fokus, tertutup, jebakan dan tautan lompat. */
async function runFocus(page, { appShell }) {
  const issues = [];
  const stops = [];
  await page.evaluate(() => {
    document.activeElement?.blur?.();
    window.scrollTo(0, 0);
  });
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const s = await page.evaluate(focusStop);
    stops.push(s);
    if (s.tag === "body" && i > 0) break; // fokus keluar dari dokumen: satu putaran selesai
  }
  const real = stops.filter((s) => s.tag !== "body");
  if (!real.length) return { issues: [{ kind: "fokus-tak-ada-tab-stop", detail: "tidak ada elemen yang menerima fokus lewat Tab", severity: "fail" }], stops: 0 };
  const noRing = real.filter((s) => !s.ok);
  if (noRing.length) issues.push({ kind: "fokus-tak-terlihat", detail: `${noRing.length}/${real.length} tab stop tanpa cincin: ${noRing.slice(0, 4).map((s) => `${s.tag} "${s.name}"`).join("; ")}`, severity: "fail", count: noRing.length });
  const thin = real.filter((s) => s.ok && !s.viaAncestor && s.ringWidth < 2);
  if (thin.length) issues.push({ kind: "fokus-cincin-<2px", detail: `${thin.length} tab stop dengan cincin di bawah 2px: ${thin.slice(0, 4).map((s) => `${s.tag} "${s.name}" ${s.ringWidth}px`).join("; ")}`, severity: "fail", count: thin.length });
  const faint = real.filter((s) => s.ok && !s.viaAncestor && s.ringContrast < 3);
  if (faint.length) issues.push({ kind: "fokus-kontras-<3", detail: `${faint.length} tab stop dengan kontras cincin di bawah 3:1: ${faint.slice(0, 4).map((s) => `${s.tag} "${s.name}" ${s.ringContrast}`).join("; ")}`, severity: "fail", count: faint.length });
  const hidden = real.filter((s) => s.obscured && s.inView);
  if (hidden.length) issues.push({ kind: "fokus-tertutup", detail: `${hidden.length} tab stop tertutup elemen lain: ${hidden.slice(0, 4).map((s) => `${s.tag} "${s.name}"`).join("; ")}`, severity: "fail", count: hidden.length });
  let repeat = 1;
  for (let i = 1; i < stops.length; i++) {
    // Input tanggal/jam bawaan punya beberapa segmen (jam, menit, tombol pemilih) yang masing-masing menerima Tab
    // pada elemen yang sama: itu bukan jebakan
    const segmented = /^(date|time|datetime-local|month|week)$/.test(stops[i].type ?? "");
    const same = !segmented && stops[i].tag === stops[i - 1].tag && stops[i].id === stops[i - 1].id && stops[i].name === stops[i - 1].name && stops[i].href === stops[i - 1].href && stops[i].x === stops[i - 1].x && stops[i].y === stops[i - 1].y;
    repeat = stops[i].tag !== "body" && same ? repeat + 1 : 1;
    if (repeat >= 4) {
      issues.push({ kind: "fokus-terjebak", detail: `fokus berhenti di ${stops[i].tag} "${stops[i].name}"`, severity: "fail" });
      break;
    }
  }
  if (appShell) {
    const first = real[0];
    const skip = first.tag === "a" && /^#/.test(first.href) && /lewati|skip|langsung ke/i.test(first.name);
    if (!skip) issues.push({ kind: "tautan-lompat-tidak-ada", detail: `tab pertama: ${first.tag} "${first.name}" ${first.href}`.slice(0, 120), severity: "fail" });
  }
  return { issues, stops: real.length };
}

async function injectCheck(page, mode, injectedCount) {
  // Peran tanpa akses melihat ForbiddenState dan halaman tidak membuat kueri data: itu keadaan yang benar
  const forbidden = await page.evaluate(() => /Anda tidak punya akses ke halaman ini/.test(document.querySelector("main")?.innerText || "")).catch(() => false);
  if (forbidden) return [{ kind: `inject-${mode}`, detail: "ForbiddenState (peran tanpa akses), tidak ada data halaman", severity: "info" }];
  if (injectedCount === 0) return [{ kind: `inject-${mode}`, detail: "halaman tidak membuat kueri data yang dapat disuntik (kueri kerangka tidak dihitung)", severity: "info" }];
  // TanStack Query mengulang galat 5xx dengan jeda; tunggu sampai tombol "Coba lagi" muncul (maksimal 9 detik)
  if (mode === "error") await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /coba lagi/i.test(b.innerText || "")), null, { timeout: 9000 }).catch(() => {});
  const r = await page.evaluate(() => {
    const alerts = [...document.querySelectorAll("[role=alert]")].filter((a) => a.getBoundingClientRect().height > 0);
    const retry = [...document.querySelectorAll("button")].filter((b) => /coba lagi/i.test(b.innerText || "") && b.getBoundingClientRect().height > 0);
    const main = document.querySelector("main") ?? document.body;
    const text = (main.innerText || "").slice(0, 3000);
    return {
      alerts: alerts.length,
      alertText: alerts.map((a) => (a.innerText || "").trim().slice(0, 50)).join("|"),
      retry: retry.length,
      boundary: /Terjadi kesalahan|Application error|Unexpected Application Error/i.test(text),
      emptyMarker: Boolean(main.querySelector("[data-empty], [data-state=empty], [data-empty-state]")) || /belum (ada|tersedia|dibaca|diaktifkan|dipasang)|tidak ada|kosong|tidak ditemukan/i.test(text),
      blank: text.trim().length < 20,
    };
  });
  if (mode === "error") {
    if (r.boundary) return [{ kind: "inject-error", detail: "galat 500 memicu error boundary, bukan ErrorState", severity: "fail" }];
    if (!r.alerts || !r.retry) return [{ kind: "inject-error", detail: `ErrorState tidak lengkap: role=alert ${r.alerts}, tombol "Coba lagi" ${r.retry} (disuntik ${injectedCount} kueri)`, severity: "fail" }];
    return [{ kind: "inject-error", detail: `ErrorState ok: ${r.alertText}`.slice(0, 120), severity: "info" }];
  }
  if (r.boundary || r.alerts) return [{ kind: "inject-empty", detail: `data kosong memicu galat: alert ${r.alerts} ${r.alertText}`.slice(0, 160), severity: "fail" }];
  if (r.blank) return [{ kind: "inject-empty", detail: "halaman kosong tanpa EmptyState", severity: "fail" }];
  if (!r.emptyMarker) return [{ kind: "inject-empty", detail: "EmptyState tidak terdeteksi (tidak ada penanda atau teks keadaan kosong)", severity: "warn" }];
  return [{ kind: "inject-empty", detail: "EmptyState terdeteksi", severity: "info" }];
}

/**
 * Buka dialog "buat/tambah" (maks 3) dan ambil gambar; untuk HP juga laci menu. Dipakai dengan --dialogs. Selagi dialog
 * terbuka diperiksa juga luapan lebar, ukuran sentuh (opts.tap, layar sentuh dengan --tap) dan axe (opts.axe), karena
 * pemeriksaan halaman biasa tidak pernah melihat isi dialog (gerbang v2b M2: tautan 42px di dialog alarm lolos).
 */
async function dialogShots(page, shotBase, vpName, opts = {}) {
  const issues = [];
  const CREATE_BTN = /^(\+\s*)?(Tambah|Buat|Baru|Catat|Input|Ubah|Edit|Atur|Kelola)\b/i;
  const buttons = page.locator("main button:visible, main a:visible[role=button]");
  const count = Math.min(await buttons.count(), 30);
  let opened = 0;
  for (let i = 0; i < count && opened < 3; i++) {
    const b = buttons.nth(i);
    const label = ((await b.innerText().catch(() => "")) || "").trim();
    if (!CREATE_BTN.test(label)) continue;
    try {
      await b.click({ timeout: 2000 });
    } catch {
      continue;
    }
    await page.waitForTimeout(400);
    if (await page.locator("[role=dialog]:visible, dialog[open]").count()) {
      opened++;
      await page.screenshot({ path: `${shotBase}__dialog${opened}.png` });
      const where = `dialog "${label}"`;
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) issues.push({ kind: "overflow-dialog", detail: `${where}: dokumen melebihi viewport ${overflow}px`, severity: "fail" });
      if (opts.tap) for (const i of await page.evaluate(tapCheck, { min: 44 })) issues.push({ ...i, kind: `${i.kind}-dialog`, detail: `${where}: ${i.detail}` });
      if (opts.axe) for (const i of await runAxe(page)) issues.push({ ...i, kind: `${i.kind}-dialog`, detail: `${where}: ${i.detail}` });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      if (await page.locator("[role=dialog]:visible, dialog[open]").count()) issues.push({ kind: "dialog-tak-tutup-dengan-Escape", detail: `"${label}"`, severity: "fail" });
    }
  }
  if (vpName.startsWith("mobile")) {
    const menu = page.getByRole("button", { name: /menu/i }).first();
    if (await menu.count()) {
      try {
        await menu.click({ timeout: 2000 });
        await page.waitForTimeout(450);
        await page.screenshot({ path: `${shotBase}__laci.png` });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      } catch {}
    }
  }
  return issues;
}

const sharedSeen = new Map(); // `${role}|${vp}` -> Set kontrol nav yang sudah dicoba
const allResults = [];
const allEvidence = [];

async function visit(context, state, { role, vpName, path, group }) {
  const touch = VIEWPORTS[vpName].hasTouch;
  const page = await context.newPage();
  const consoleErrors = [];
  const badResponses = [];
  const clickAnswers = [];
  let phase = "muat";
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const t = msg.text();
    // Respons 4xx/5xx sudah dilaporkan lewat daftar HTTP; galat konsol bawaannya tidak diulang
    if (/Failed to load resource/.test(t)) return;
    if (flags.inject && /status of 5\d\d|500/.test(t)) return;
    if (role === "publik" && /status of 401/.test(t)) return;
    if (/ERR_BLOCKED_BY_CLIENT|blockedbyclient/i.test(t)) return;
    consoleErrors.push(t.slice(0, 300));
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${String(e.message).slice(0, 300)}`));
  page.on("response", (res) => {
    const st = res.status();
    if (st < 400 || !res.url().startsWith(BASE)) return;
    const u = new URL(res.url());
    if (flags.inject === "error" && u.pathname.startsWith("/api/")) return;
    // Tanpa sesi, 401 memang jawaban yang benar: beranda portal, dan /api/me saat jalur staf mengarahkan ke /login
    if (st === 401 && ["/api/portal/home", "/api/me"].includes(u.pathname) && ["publik"].includes(role)) return;
    // Jawaban validasi (400, 409, 422) untuk GET yang dipicu klik (mis. "Baca router" pada router seed tanpa kredensial API)
    // adalah akibat yang memang diamati dari kontrol itu, bukan isu berat: dicatat sebagai info (gerbang v2b M1)
    if (phase === "klik" && res.request().method() === "GET" && [400, 409, 422].includes(st)) {
      clickAnswers.push(`${st} GET ${u.pathname}`);
      return;
    }
    badResponses.push(`${st} ${res.request().method()} ${u.pathname}`);
  });

  const entry = { role, viewport: vpName, path, group, status: null, issues: [], consoleErrors, badResponses, facts: null, metrics: {} };
  const dir = join(OUT, role, vpName);
  mkdirSync(dir, { recursive: true });
  const shotBase = join(dir, slug(path));
  const injectedBefore = state.injected.length;
  const isPrint = /^\/(kuitansi|portal\/kuitansi|voucher-hotspot\/cetak)/.test(path);
  const appShell = group === "staff" && !isPrint && !path.startsWith("/halaman-tidak-ada");
  const add = (list) => entry.issues.push(...list);

  try {
    await prepareClient(page, flags);
    const resp = await page.goto(BASE + path, { waitUntil: "load", timeout: 60_000 });
    entry.status = resp?.status() ?? null;
    await page.waitForLoadState("networkidle", { timeout: IDLE_MS }).catch(() => {});
    await page.waitForTimeout(flags.cpuThrottle > 1 ? 1500 : 700);
    const u = new URL(page.url());
    entry.finalUrl = u.pathname + u.search;
    entry.facts = await page.evaluate(pageFacts);

    // Landmark per jenis dokumen (R-39): kerangka staf, PWA teknisi dan portal memakai set penuh (banner, nav, main, footer;
    // formulir hasil kerja teknisi menyembunyikan bilah tab, jadi navnya tidak diwajibkan di sana), halaman publik
    // (masuk, isolir, cek tagihan) banner, main dan footer, lembar cetak tidak diperiksa.
    const landmarks = isPrint
      ? false
      : appShell || group === "portal"
        ? "app"
        : group === "teknisi"
          ? /\/isi$/.test(path)
            ? "public"
            : "app"
          : group === "public"
            ? "public"
            : "main";
    add(await page.evaluate(basicChecks, { mobile: vpName.startsWith("mobile") && !isPrint, landmarks }));
    if (!isPrint) add(await page.evaluate(scrollPaddingCheck));
    add(await page.evaluate(glassCheck, { expectSolid: flags.reducedTransparency || flags.glass === "mati" }));
    if (flags.reducedMotion) add(await page.evaluate(motionCheck));
    if (flags.tap && touch && !isPrint) add(await page.evaluate(tapCheck, { min: isTechnicianPath(path) ? 48 : 44 }));
    if (flags.cursor) add(await page.evaluate(cursorCheck));
    if (flags.axe) add(await runAxe(page));
    if (flags.inject) {
      // Hanya suntikan dari halaman ini (konkurensi > 1 berbagi state) dan bukan kueri kerangka
      const own = state.injected.slice(injectedBefore).filter((i) => (i.page === page || i.page === null) && isPageQuery(i.api, path));
      add(await injectCheck(page, flags.inject, own.length));
    }

    if (flags.cls || flags.cpuThrottle > 1) {
      const m = await page.evaluate(() => ({ cls: window.__qa?.cls ?? 0, shifts: window.__qa?.shifts ?? [], longTasks: window.__qa?.longTasks ?? [], csp: window.__qa?.csp ?? [] }));
      entry.metrics = { cls: Math.round(m.cls * 1000) / 1000, longTaskCount: m.longTasks.length, longTaskMs: m.longTasks.reduce((a, b) => a + b, 0), lab: true };
      if (flags.cls && m.cls > 0.1) add([{ kind: "cls-lab", detail: `CLS lab ${m.cls.toFixed(3)} > 0.1 (${m.shifts.slice(0, 4).map((s) => `${s.v}@${s.t}ms`).join(", ")})`, severity: "fail" }]);
    }
    if (flags.csp) {
      const violations = await page.evaluate(() => window.__qa?.csp ?? []);
      for (const v of violations) add([{ kind: "pelanggaran-csp", detail: v.slice(0, 200), severity: "fail" }]);
    }
    if (flags.focus) {
      const f = await runFocus(page, { appShell });
      add(f.issues);
      entry.metrics.tabStops = f.stops;
    }

    // Screenshot: penuh (viewport sementara diperbesar karena isi menggulir di <main>) dan/atau layar pertama
    if (flags.shots !== "none") {
      const vp = VIEWPORTS[vpName];
      const wantFull = flags.shots === "full" || flags.shots === "both";
      const wantFold = flags.shots === "fold" || flags.shots === "both";
      await page.evaluate(() => {
        document.activeElement?.blur?.();
        window.scrollTo(0, 0);
        const m = document.querySelector("main");
        if (m) m.scrollTop = 0;
      });
      if (wantFold) await page.screenshot({ path: `${shotBase}${wantFull ? "__fold" : ""}.png` });
      if (wantFull) {
        const full = await page.evaluate(fullHeight);
        await page.setViewportSize({ width: vp.width, height: Math.min(Math.max(full, vp.height), 4000) });
        await page.waitForTimeout(250);
        await page.screenshot({ path: `${shotBase}.png` });
        await page.setViewportSize({ width: vp.width, height: vp.height });
      }
    }
    if (flags.dialogs && !isPrint && group === "staff") add(await dialogShots(page, shotBase, vpName, { tap: flags.tap && touch, axe: flags.axe }));
    if (flags.click === "safe" && !isPrint) {
      phase = "klik";
      const key = `${role}|${vpName}`;
      if (!sharedSeen.has(key)) sharedSeen.set(key, new Set());
      const ev = await clickSafe({ page, base: BASE, role, viewport: vpName, path, state, seenShared: sharedSeen.get(key), maxPerPage: flags.clickMax });
      allEvidence.push(...ev);
      const failing = ev.filter((e) => e.status === "fail");
      for (const f of failing) add([{ kind: "klik-gagal", detail: `${f.control.role} "${f.control.name}": ${f.effect}; ${f.detail}`.slice(0, 300), severity: "fail" }]);
      for (const w of ev.filter((e) => e.status === "warn")) add([{ kind: "klik-peringatan", detail: `${w.control.role} "${w.control.name}": ${w.detail}`.slice(0, 300), severity: "warn" }]);
    }
  } catch (e) {
    entry.issues.push({ kind: "gagal-memuat", detail: String(e.message).slice(0, 200), severity: "fail" });
  }
  await page.close().catch(() => {});
  for (const a of new Set(clickAnswers)) entry.issues.push({ kind: "jawaban-validasi-klik", detail: `${a}: jawaban validasi untuk GET hasil klik, halaman menampilkannya sebagai pesan`, severity: "info" });

  const seen = new Set();
  entry.issues = entry.issues.filter((i) => {
    const k = `${i.kind}|${i.detail}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  allResults.push(entry);
  const nFail = entry.issues.filter((i) => i.severity === "fail").length + consoleErrors.length + badResponses.length;
  const nWarn = entry.issues.filter((i) => i.severity === "warn").length;
  console.log(`${nFail ? "!!" : nWarn ? "~~" : "ok"} ${role.padEnd(11)} ${vpName.padEnd(9)} ${path}${nFail || nWarn ? `  (${nFail} berat, ${nWarn} peringatan)` : ""}`);
}

async function loginPortal(browser, ownerCred, vpName, custKey = "Aktif A") {
  // Staf pemilik membuat tautan masuk satu kali; konteks pelanggan baru membukanya (tidak ada pengaturan yang diubah)
  const cust = seed.subscriptions?.[custKey]?.customerId;
  if (!cust || !ownerCred) return null;
  const staffCtx = await browser.newContext();
  try {
    const login = await staffCtx.request.post(`${BASE}/api/auth/sign-in/email`, { data: ownerCred, headers: { origin: BASE } });
    if (!login.ok()) return null;
    const res = await staffCtx.request.post(`${BASE}/api/customers/${cust}/portal/login-link`, { data: {}, headers: { origin: BASE } });
    if (!res.ok()) return null;
    const { url } = await res.json();
    const u = new URL(url, BASE);
    return `${BASE}${u.pathname}${u.search}${u.hash}`;
  } finally {
    await staffCtx.close();
  }
}

/**
 * Satu sesi portal per run: tautan masuk dibuat dan dibuka SEKALI, lalu cookie pelanggan dipakai ulang oleh semua
 * pekerjaan portal. Sebelumnya tiap pekerjaan membuat tautan sendiri (balapan batas 20 tautan per 15 menit) dan
 * menutup halaman 800ms setelah load, sebelum /api/portal/link/consume selesai bila API lambat.
 * Satu sesi per pelanggan contoh ("Aktif A" untuk halaman umum, "Aktif B" untuk kuitansi dan tiketnya). Percobaan yang
 * gagal TIDAK disimpan: pekerjaan berikutnya mencoba lagi (dulu satu kegagalan menonaktifkan portal untuk seluruh run).
 * @type {Map<string, Promise<import("playwright").Cookie[] | null>>}
 */
const portalCookies = new Map();
async function portalSession(context, vpName, custKey = "Aktif A") {
  if (!portalCookies.has(custKey)) {
    const attempt = (async () => {
      const link = await loginPortal(context.browser(), seed.credentials.owner, vpName, custKey);
      if (!link) return null;
      const p = await context.newPage();
      try {
        await p.goto(link, { waitUntil: "load", timeout: 30_000 }).catch(() => {});
        // Masuk selesai bila sudah di /portal (bukan halaman masuk) dan navigasi "Menu portal" tampil
        await p.waitForURL((u) => u.pathname.startsWith("/portal") && !u.pathname.startsWith("/portal/masuk"), { timeout: 30_000 });
        await p.getByRole("navigation", { name: "Menu portal" }).first().waitFor({ timeout: 30_000 });
      } catch {
        return null;
      } finally {
        await p.close();
      }
      const cookies = (await context.cookies()).filter((c) => c.name.endsWith("omvi_portal"));
      return cookies.length ? cookies : null;
    })();
    portalCookies.set(custKey, attempt);
    const got = await attempt;
    if (!got) portalCookies.delete(custKey);
    return got;
  }
  const cookies = await portalCookies.get(custKey);
  if (cookies) await context.addCookies(cookies);
  return cookies;
}

// ---------------------------------------------------------------------------
async function main() {
  const browser = await chromium.launch();
  if (args["stub-isolir"]) await prepareIsolirStub(browser);

  /** Satu pekerjaan = satu (role, viewport) dengan kontekstnya sendiri. */
  const jobs = [];
  for (const vp of viewportNames) {
    if (!args["no-public"] && wantedRoles.includes("publik")) jobs.push({ role: "publik", vp, cred: null, list: filt(pages.publicPages), group: "public" });
    if (wantedRoles.includes("portal") && seed.credentials?.owner) {
      jobs.push({ role: "portal", vp, cred: null, list: filt(pages.portalSignedIn), group: "portal", portal: "Aktif A" });
      // Kuitansi dan tiket "Aktif B": kuitansi seed milik Aktif B (milik Aktif A dibatalkan, jadi tidak tampil di portal)
      if (pages.portalSignedInB.length) jobs.push({ role: "portal", vp, cred: null, list: filt(pages.portalSignedInB), group: "portal", portal: "Aktif B" });
    }
    for (const role of ALL_ROLES) {
      if (!wantedRoles.includes(role) || !seed.credentials?.[role]) continue;
      const list = pagesForRole(role, pages, filt);
      jobs.push({ role, vp, cred: seed.credentials[role], list: args["max-pages"] ? list.slice(0, Number(args["max-pages"])) : list, group: "staff" });
    }
  }

  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const job = jobs[next++];
      let made;
      try {
        made = await newContext(browser, { base: BASE, viewportName: job.vp, flags, csp, stubs, cred: job.cred });
        if (job.portal && !(await portalSession(made.context, job.vp, job.portal))) {
          console.warn("portal: sesi pelanggan tidak bisa dibuat (portal belum aktif?), dilewati");
          await made.context.close();
          continue;
        }
        for (const path of job.list) {
          const group = job.group === "staff" && isTechnicianPath(path) ? "teknisi" : job.group;
          await visit(made.context, made.state, { role: job.role, vpName: job.vp, path, group });
        }
      } catch (e) {
        console.error(`Pekerjaan ${job.role}/${job.vp} gagal: ${e.message}`);
        allResults.push({ role: job.role, viewport: job.vp, path: "(konteks)", issues: [{ kind: "gagal-memuat", detail: String(e.message).slice(0, 200), severity: "fail" }], consoleErrors: [], badResponses: [] });
      } finally {
        await made?.context.close().catch(() => {});
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(jobs.length, 1)) }, worker));
  } finally {
    await browser.close();
  }
}

await main();
const summary = writeSummary(OUT, allResults, { flags, base: BASE, viewports: viewportNames });
if (flags.click) writeEvidence(OUT, allEvidence, { base: BASE });
console.log(`\nSelesai: ${allResults.length} halaman; berat ${summary.fail}, peringatan ${summary.warn}. Ringkasan: ${join(OUT, "ringkasan.md")}`);
process.exit(summary.fail && !args["no-fail"] ? 1 : 0);
