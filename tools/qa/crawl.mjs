#!/usr/bin/env node
/**
 * Crawler QA tampilan: mengunjungi setiap halaman aplikasi staf per role (desktop 1366x768 dan mobile 390x844)
 * plus halaman publik (/isolir, /cek-tagihan, /portal) dan PWA teknisi, lalu mencatat masalah:
 * error konsol, respons 4xx/5xx tak terduga, error boundary, overflow horizontal di mobile, teks Inggris/placeholder,
 * field tanpa label, tombol tanpa nama, fokus keyboard tak terlihat, dialog yang tak bisa ditutup.
 * Screenshot disimpan di folder scratch (di luar repo; JANGAN di-commit).
 *
 * Pemakaian (server API & web harus sudah jalan, data dari apps/api/src/scripts/seed-qa.ts):
 *   node tools/qa/crawl.mjs --base http://localhost:5212 --creds <qa-credentials.json> --out <folder> \
 *        [--roles owner,kasir] [--viewports desktop,mobile] [--only /customers] [--no-dialogs]
 *
 * Playwright: `corepack pnpm exec playwright install chromium` sekali.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: args } = parseArgs({
  options: {
    base: { type: "string", default: "http://localhost:5212" },
    creds: { type: "string" },
    out: { type: "string", default: "qa-out" },
    roles: { type: "string" },
    viewports: { type: "string", default: "desktop,mobile" },
    only: { type: "string" },
    "no-dialogs": { type: "boolean", default: false },
    // Hanya layar pertama (tanpa memperbesar viewport): gambar lebih terbaca untuk tinjauan visual halaman panjang
    fold: { type: "boolean", default: false },
  },
});
if (!args.creds) {
  console.error("Wajib: --creds <qa-credentials.json> (dibuat oleh seed-qa.ts)");
  process.exit(1);
}
const seed = JSON.parse(readFileSync(args.creds, "utf8"));
const BASE = args.base.replace(/\/$/, "");
const OUT = args.out;
mkdirSync(OUT, { recursive: true });

const VIEWPORTS = {
  desktop: { width: 1366, height: 768 },
  mobile: { width: 390, height: 844 },
};
const viewports = args.viewports.split(",").filter((v) => v in VIEWPORTS);

const ALL_ROLES = ["owner", "super_admin", "admin", "kasir", "noc", "teknisi", "sales"];
const roles = (args.roles ? args.roles.split(",") : ALL_ROLES).filter((r) => seed.credentials[r]);

// ---------------------------------------------------------------------------
// Daftar halaman
// ---------------------------------------------------------------------------
const firstSub = Object.values(seed.subscriptions ?? {})[0];
const sub = (k) => seed.subscriptions?.[k];
const wo = (k) => seed.workOrders?.[k];
const STAFF_PAGES = [
  "/",
  "/customers",
  "/customers/new",
  sub("Aktif A") && `/customers/${sub("Aktif A").customerId}`,
  sub("Isolir") && `/customers/${sub("Isolir").customerId}`,
  sub("Menunggu Pasang") && `/customers/${sub("Menunggu Pasang").customerId}`,
  sub("Aktif A") && `/customers/${sub("Aktif A").customerId}?tab=jaringan`,
  "/leads",
  "/leads/new",
  seed.leads?.[0] && `/leads/${seed.leads[0]}`,
  "/work-orders",
  "/work-orders/new",
  "/work-orders/validation",
  wo("in_progress") && `/work-orders/${wo("in_progress")}`,
  wo("submitted") && `/work-orders/${wo("submitted")}`,
  "/my-tasks",
  "/tickets",
  seed.tickets?.[0] && `/tickets/${seed.tickets[0]}`,
  "/inbox",
  seed.conversations?.[0] && `/inbox?c=${seed.conversations[0]}`,
  "/messages",
  "/templates",
  "/kasir",
  "/kasir/riwayat",
  "/kasir/setoran",
  "/penagihan",
  "/finance",
  "/inventory",
  "/laporan",
  "/topology",
  "/map",
  "/noc",
  "/noc/alarms",
  "/noc/provisioning",
  "/noc/acs",
  "/network/routers",
  "/network/reconciliation",
  "/voucher-hotspot",
  "/staff",
  "/settings",
  "/system",
  "/halaman-tidak-ada",
].filter(Boolean);
// Tab/sub-halaman yang hanya dibuka lewat parameter URL (diperiksa untuk owner)
const TAB_PAGES = [
  ...(sub("Aktif A") ? ["layanan", "tagihan", "perangkat", "tiket", "riwayat", "lokasi"].map((t) => `/customers/${sub("Aktif A").customerId}?tab=${t}`) : []),
  ...["kas", "transfer", "kategori", "fee", "kasbon", "online", "laporan"].map((t) => `/finance?tab=${t}`),
  ...["saya", "mutasi", "aset", "model", "rab", "supplier"].map((t) => `/inventory?tab=${t}`),
  ...["reminder", "cabut", "riwayat"].map((t) => `/penagihan?tab=${t}`),
  ...["receivables", "customers", "operations", "finance", "inventory"].map((r) => `/laporan?report=${r}`),
  "/voucher-hotspot/cetak",
  seed.voucherBatchId && `/voucher-hotspot/cetak?batchId=${seed.voucherBatchId}`,
].filter(Boolean);
const TEKNISI_PAGES = ["/teknisi", "/teknisi/antrean", "/teknisi/akun", wo("assigned") && `/teknisi/wo/${wo("assigned")}`, wo("in_progress") && `/teknisi/wo/${wo("in_progress")}/isi`].filter(Boolean);
const PUBLIC_PAGES = ["/login", "/isolir", "/cek-tagihan", "/portal"];

// ---------------------------------------------------------------------------
// Pemeriksaan di dalam halaman
// ---------------------------------------------------------------------------
function pageChecks({ mobile }) {
  const issues = [];
  // Didefinisikan di dalam fungsi: pageChecks dikirim ke browser sebagai teks
  const ENGLISH_WORDS = /\b(Loading\.\.\.|Submit|Cancel|Save|Delete|Search|No data|No results|Something went wrong|Undefined|Lorem ipsum|TODO|Click here|Sign in|Log in|Log out|Welcome)\b|\[object Object\]|\bNaN\b|\bundefined\b/;
  const doc = document.documentElement;
  const mainEl = document.querySelector("main");
  const overflowing = doc.scrollWidth > window.innerWidth + 1 || (mainEl && mainEl.scrollWidth > mainEl.clientWidth + 1);
  if (mobile && overflowing) {
    // Cari elemen penyebab overflow
    const culprits = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > window.innerWidth + 1 && getComputedStyle(el).position !== "fixed") {
        // Abaikan elemen di dalam kontainer yang boleh di-scroll
        let p = el.parentElement;
        let scrollable = false;
        while (p && p !== document.body) {
          const ox = getComputedStyle(p).overflowX;
          if (ox === "auto" || ox === "scroll" || ox === "hidden") {
            scrollable = true;
            break;
          }
          p = p.parentElement;
        }
        if (!scrollable) culprits.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")}`);
      }
      if (culprits.length >= 5) break;
    }
    issues.push({ kind: "overflow-x", detail: `scrollWidth ${doc.scrollWidth}/${mainEl ? mainEl.scrollWidth : "-"} > ${window.innerWidth};${culprits.join(" | ")}` });
  }

  const text = document.body.innerText || "";
  if (/Terjadi kesalahan|Something went wrong|Application error|Unexpected Application Error/i.test(text) && !/tidak ditemukan/i.test(text.slice(0, 80))) {
    issues.push({ kind: "error-boundary", detail: text.slice(0, 160).replace(/\s+/g, " ") });
  }
  const m = text.match(ENGLISH_WORDS);
  if (m) issues.push({ kind: "teks-inggris/placeholder", detail: m[0] });

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const nameOf = (el) => (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title") || "").trim();
  // Field tanpa label
  for (const el of document.querySelectorAll("input, select, textarea")) {
    if (!visible(el)) continue;
    const type = el.getAttribute("type");
    if (type === "hidden" || type === "file" && !visible(el)) continue;
    const hasLabel = el.labels && el.labels.length > 0;
    const wrapped = el.closest("label");
    if (!hasLabel && !wrapped && !nameOf(el)) {
      issues.push({ kind: "field-tanpa-label", detail: `${el.tagName.toLowerCase()}[type=${type ?? ""}] name=${el.getAttribute("name") ?? ""} placeholder=${el.getAttribute("placeholder") ?? ""}` });
    }
  }
  // Tombol / tautan tanpa nama
  for (const el of document.querySelectorAll("button, a[href], [role=button]")) {
    if (!visible(el)) continue;
    const label = (el.innerText || "").trim() || nameOf(el);
    if (!label) issues.push({ kind: "tombol-tanpa-nama", detail: `${el.tagName.toLowerCase()} ${String(el.className).slice(0, 60)}` });
  }
  // Tautan rusak (href kosong/#)
  for (const a of document.querySelectorAll("a")) {
    const h = a.getAttribute("href");
    if (visible(a) && (h === "" || h === "#")) issues.push({ kind: "tautan-kosong", detail: (a.innerText || "").trim().slice(0, 40) });
  }
  // Gambar rusak
  for (const img of document.querySelectorAll("img")) {
    if (visible(img) && img.complete && img.naturalWidth === 0) issues.push({ kind: "gambar-rusak", detail: img.getAttribute("src") ?? "" });
  }
  // Teks terpotong tanpa ellipsis di tombol (clipping sederhana)
  for (const el of document.querySelectorAll("button, a, th, td, h1, h2, h3, label")) {
    if (!visible(el)) continue;
    const s = getComputedStyle(el);
    if ((s.overflow === "hidden" || s.overflowX === "hidden") && s.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 2 && s.whiteSpace === "nowrap") {
      issues.push({ kind: "teks-terpotong", detail: (el.innerText || "").trim().slice(0, 50) });
    }
  }
  return issues;
}

/** Tab beberapa kali: fokus harus berpindah dan punya indikator yang terlihat. */
async function focusCheck(page) {
  const results = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return { ok: false, tag: "body" };
      const s = getComputedStyle(el);
      const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
      const shadow = s.boxShadow && s.boxShadow !== "none";
      const ringParent = el.closest("[class*='focus-within']");
      return { ok: outline || shadow || Boolean(ringParent), tag: el.tagName.toLowerCase(), text: (el.innerText || el.getAttribute("aria-label") || "").slice(0, 30) };
    });
    results.push(r);
  }
  const bad = results.filter((r) => !r.ok);
  return bad.length === results.length ? [{ kind: "fokus-tak-terlihat", detail: JSON.stringify(bad.slice(0, 2)) }] : [];
}

const slug = (p) => (p === "/" ? "home" : p.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 80));

const CREATE_BTN = /^(\+\s*)?(Tambah|Buat|Baru|Catat|Input|Ubah|Edit|Atur|Kelola)\b/i;

async function dialogChecks(page, shotBase) {
  const issues = [];
  const buttons = page.locator("main button:visible, main a:visible[role=button], [data-page] button:visible");
  const count = Math.min(await buttons.count(), 40);
  let opened = 0;
  for (let i = 0; i < count && opened < 3; i++) {
    const b = buttons.nth(i);
    const label = ((await b.innerText().catch(() => "")) || "").trim();
    if (!CREATE_BTN.test(label)) continue;
    const url = page.url();
    try {
      await b.click({ timeout: 2000 });
    } catch {
      continue;
    }
    await page.waitForTimeout(400);
    const dlg = page.locator("[role=dialog]:visible, dialog[open]").first();
    if (await dlg.count()) {
      opened++;
      await page.screenshot({ path: `${shotBase}__dialog${opened}.png` });
      // field di dalam dialog juga diperiksa
      issues.push(...(await page.evaluate(pageChecks, { mobile: false })).filter((x) => x.kind === "field-tanpa-label").map((x) => ({ ...x, detail: `dialog "${label}": ${x.detail}` })));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      if (await dlg.count()) {
        // coba tombol Batal/Tutup
        const close = page.getByRole("button", { name: /Batal|Tutup|Close|×|✕/i }).first();
        if (await close.count()) await close.click({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(300);
        if (await page.locator("[role=dialog]:visible, dialog[open]").count()) issues.push({ kind: "dialog-tak-bisa-ditutup", detail: `"${label}"` });
        else issues.push({ kind: "dialog-tak-tutup-dengan-Escape", detail: `"${label}"` });
      }
    } else if (page.url() !== url) {
      await page.goBack().catch(() => {});
      await page.waitForTimeout(300);
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
async function visit(context, role, vpName, path, results, { dialogs }) {
  const page = await context.newPage();
  const consoleErrors = [];
  const badResponses = [];
  page.on("console", (msg) => {
    if (msg.type() === "error" && !(role === "publik" && /status of 401/.test(msg.text()))) consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${String(e.message).slice(0, 300)}`));
  page.on("response", (res) => {
    const st = res.status();
    if (st >= 400 && res.url().startsWith(BASE)) {
      const u = new URL(res.url());
      // Wajar: halaman /portal mengecek sesi pelanggan dan dijawab 401 saat belum masuk
      if (st === 401 && u.pathname === "/api/portal/home" && role === "publik") return;
      badResponses.push(`${st} ${res.request().method()} ${u.pathname}`);
    }
  });
  const entry = { role, viewport: vpName, path, issues: [], consoleErrors, badResponses, status: null };
  const shot = join(OUT, role, vpName);
  mkdirSync(shot, { recursive: true });
  const shotBase = join(shot, slug(path));
  try {
    const resp = await page.goto(BASE + path, { waitUntil: "load", timeout: 60_000 });
    entry.status = resp?.status() ?? null;
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(600);
    entry.finalUrl = new URL(page.url()).pathname + new URL(page.url()).search;
    entry.issues.push(...(await page.evaluate(pageChecks, { mobile: vpName === "mobile" && !path.includes("/cetak") })));
    // Konten utama menggulir di dalam <main> (tinggi layar tetap): perbesar viewport sementara agar seluruh isi terfoto
    const full = await page.evaluate(() => {
      const m = document.querySelector("main");
      return Math.max(document.documentElement.scrollHeight, m ? m.scrollHeight + m.getBoundingClientRect().top : 0);
    });
    const vp = VIEWPORTS[vpName];
    if (!args.fold) await page.setViewportSize({ width: vp.width, height: Math.min(Math.max(full, vp.height), 4000) });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${shotBase}.png` });
    await page.setViewportSize(vp);
    if (vpName === "desktop") entry.issues.push(...(await focusCheck(page)));
    if (dialogs && !args["no-dialogs"] && vpName === "desktop") entry.issues.push(...(await dialogChecks(page, shotBase)));
  } catch (e) {
    entry.issues.push({ kind: "gagal-memuat", detail: String(e.message).slice(0, 200) });
  }
  await page.close();
  // Dedupe isu identik
  const seen = new Set();
  entry.issues = entry.issues.filter((i) => {
    const k = `${i.kind}|${i.detail}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  results.push(entry);
  const flag = entry.issues.length + consoleErrors.length + badResponses.length;
  console.log(`${flag ? "!!" : "ok"} ${role.padEnd(11)} ${vpName.padEnd(7)} ${path}${flag ? `  (${entry.issues.length} isu, ${consoleErrors.length} konsol, ${badResponses.length} http)` : ""}`);
}

async function loginContext(browser, vp, cred) {
  const context = await browser.newContext({ viewport: VIEWPORTS[vp], locale: "id-ID", timezoneId: "Asia/Jakarta", serviceWorkers: "block" });
  if (cred) {
    const res = await context.request.post(`${BASE}/api/auth/sign-in/email`, {
      data: { email: cred.email, password: cred.password },
      headers: { origin: BASE },
    });
    if (!res.ok()) throw new Error(`Login ${cred.email} gagal: ${res.status()}`);
  }
  return context;
}

const browser = await chromium.launch();
const results = [];
const only = args.only;
const filt = (list) => (only ? list.filter((p) => p.startsWith(only)) : list);

try {
  // Halaman publik tanpa sesi
  for (const vp of viewports) {
    const ctx = await loginContext(browser, vp, null);
    for (const p of filt(PUBLIC_PAGES)) await visit(ctx, "publik", vp, p, results, { dialogs: false });
    await ctx.close();
  }
  for (const role of roles) {
    for (const vp of viewports) {
      const ctx = await loginContext(browser, vp, seed.credentials[role]);
      const pages = role === "teknisi" ? [...TEKNISI_PAGES, ...filt(STAFF_PAGES).slice(0, 3)] : [...filt(STAFF_PAGES), ...(role === "owner" ? [...filt(TAB_PAGES), ...TEKNISI_PAGES] : [])];
      for (const p of pages) await visit(ctx, role, vp, p, results, { dialogs: true });
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.issues.length || r.consoleErrors.length || r.badResponses.length);
const lines = ["# Hasil crawl QA", "", `Halaman diperiksa: ${results.length}; bermasalah: ${bad.length}`, ""];
for (const r of bad) {
  lines.push(`## ${r.role} / ${r.viewport} / ${r.path}${r.finalUrl && r.finalUrl !== r.path ? ` (-> ${r.finalUrl})` : ""}`);
  for (const i of r.issues) lines.push(`- [${i.kind}] ${i.detail}`);
  for (const c of new Set(r.consoleErrors)) lines.push(`- [konsol] ${c}`);
  for (const b of new Set(r.badResponses)) lines.push(`- [http] ${b}`);
  lines.push("");
}
writeFileSync(join(OUT, "ringkasan.md"), lines.join("\n"));
console.log(`\nSelesai: ${results.length} halaman, ${bad.length} bermasalah. Ringkasan: ${join(OUT, "ringkasan.md")}`);
