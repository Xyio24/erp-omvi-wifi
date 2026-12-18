#!/usr/bin/env node
/**
 * PDF cetak (rencana redesain 9.1 "Print"): kuitansi A5, struk thermal 58mm dan kartu voucher A4 dibuat dengan
 * page.pdf() dan diperiksa dalam emulasi media print:
 *   - teks harus netral (hitam/abu-abu, tanpa warna), karena printer thermal 1-bit dan kuitansi adalah bukti;
 *   - logo A5 tetap berwarna, logo 58mm harus hitam-putih (filter grayscale);
 *   - tidak ada kaca (backdrop-filter) dan tidak ada overflow horizontal;
 *   - PDF sah (header %PDF) dengan jumlah halaman yang tercatat.
 * Catatan jujur: pemeriksaan warna memakai gaya komputasi di media print, bukan analisis piksel PDF; cetak ke
 * printer sungguhan tetap masuk daftar UAT "belum diverifikasi di perangkat".
 *
 *   node tools/qa/print-pdf.mjs --base http://localhost:<port> --creds <creds.json> --out <folder di luar repo>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { assertAllowedBase, fail, readArgs, readCreds } from "./lib/config.mjs";

const args = readArgs({ "no-fail": { type: "boolean", default: false } });
if (!args.base) fail("Wajib: --base <url>");
const BASE = assertAllowedBase(args.base);
const seed = readCreds(args.creds);
const OUT = resolve(args.out ?? "qa-out/print");
mkdirSync(OUT, { recursive: true });

const targets = [
  seed.paymentId && { key: "kuitansi-a5", path: `/kuitansi/${seed.paymentId}?layout=a5`, logo: "color", pdf: { preferCSSPageSize: true, printBackground: true } },
  seed.paymentId && { key: "struk-58mm", path: `/kuitansi/${seed.paymentId}?layout=58mm`, logo: "gray", pdf: { width: "58mm", preferCSSPageSize: true, printBackground: true } },
  seed.voucherBatchId && { key: "voucher-a4", path: `/voucher-hotspot/cetak?batchId=${seed.voucherBatchId}`, logo: null, pdf: { format: "A4", preferCSSPageSize: true, printBackground: true } },
].filter(Boolean);
if (!targets.length) fail("creds.json tidak berisi paymentId atau voucherBatchId (jalankan seed-qa versi terbaru)");

/** Dijalankan di dalam halaman (media print). */
function inspect({ expectLogo }) {
  const issues = [];
  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const sat = (c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  const colored = [];
  let textNodes = 0;
  for (const el of document.querySelectorAll("body *")) {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden") continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue;
    textNodes++;
    const c = parse(s.color);
    // Ambang 27: abu tua mark-neutral #374151 (selisih kanal 26) adalah warna label cetak yang sah (R-31), bukan teks berwarna
    if (c && c.a > 0.05 && sat(c) > 27) colored.push(`${el.tagName.toLowerCase()} "${(el.textContent || "").trim().slice(0, 24)}" ${s.color}`);
  }
  if (colored.length) issues.push({ kind: "teks-berwarna-di-cetak", severity: "fail", detail: `${colored.length} dari ${textNodes}: ${colored.slice(0, 5).join("; ")}` });
  const glass = [...document.querySelectorAll("body *")].filter((e) => {
    const bf = getComputedStyle(e).backdropFilter;
    return bf && bf !== "none";
  });
  if (glass.length) issues.push({ kind: "kaca-di-cetak", severity: "fail", detail: `${glass.length} elemen ber-backdrop-filter pada media print` });
  if (document.documentElement.scrollWidth > window.innerWidth + 1) issues.push({ kind: "overflow-di-cetak", severity: "warn", detail: `${document.documentElement.scrollWidth} > ${window.innerWidth}` });
  // Logo unggahan (<img>) atau tanda logo bawaan (SVG role=img berlabel "Logo ...")
  const logos = [
    ...[...document.querySelectorAll("img")].filter((i) => /logo/i.test(i.alt || i.src)),
    ...[...document.querySelectorAll('svg[role="img"]')].filter((s) => /logo/i.test(s.getAttribute("aria-label") || "")),
  ];
  let logoInfo = "tidak ada logo";
  if (expectLogo) {
    if (!logos.length) issues.push({ kind: "logo-tidak-ada", severity: "warn", detail: "logo tidak tampil (belum diunggah di data uji?)" });
    else {
      // filter boleh dipasang di pembungkus logo (tanda bawaan 58mm memakai grayscale pada span di luarnya)
      const filters = [];
      for (let e = logos[0]; e && e !== document.body; e = e.parentElement) {
        const ef = getComputedStyle(e).filter;
        if (ef && ef !== "none") filters.push(ef);
      }
      const f = filters.join(" ") || "none";
      logoInfo = `filter=${f}`;
      const gray = /grayscale\((1|100%)\)/.test(f);
      if (expectLogo === "gray" && !gray) issues.push({ kind: "logo-58mm-tidak-hitam-putih", severity: "fail", detail: `filter ${f}` });
      if (expectLogo === "color" && gray) issues.push({ kind: "logo-a5-kehilangan-warna", severity: "fail", detail: `filter ${f}` });
    }
  }
  return { issues, textNodes, logoInfo };
}

const browser = await chromium.launch();
const report = [];
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 1200 }, locale: "id-ID", timezoneId: "Asia/Jakarta", serviceWorkers: "block" });
  const login = await context.request.post(`${BASE}/api/auth/sign-in/email`, { data: seed.credentials.owner, headers: { origin: BASE } });
  if (!login.ok()) fail(`Login owner gagal: ${login.status()}`);
  await context.route("**/*", (route) => (new URL(route.request().url()).origin === new URL(BASE).origin || ["data:", "blob:"].includes(new URL(route.request().url()).protocol) ? route.continue() : route.abort("blockedbyclient")));
  for (const t of targets) {
    const page = await context.newPage();
    const entry = { key: t.key, path: t.path, issues: [], pages: null, bytes: 0 };
    try {
      await page.goto(BASE + t.path, { waitUntil: "load", timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 12_000 }).catch(() => {});
      await page.waitForTimeout(700);
      await page.emulateMedia({ media: "print" });
      const res = await page.evaluate(inspect, { expectLogo: t.logo });
      entry.issues.push(...res.issues);
      entry.textNodes = res.textNodes;
      entry.logo = res.logoInfo;
      // Struk 58mm: halaman menghitung sendiri tingginya di @page (components/print/page-css.ts), jadi PDF memakai
      // ukuran @page halaman (preferCSSPageSize) dan alat ini tidak memaksakan tinggi sendiri.
      const pdf = await page.pdf(t.pdf);
      entry.bytes = pdf.length;
      const head = pdf.subarray(0, 5).toString("latin1");
      if (head !== "%PDF-") entry.issues.push({ kind: "pdf-tidak-sah", severity: "fail", detail: head });
      entry.pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
      writeFileSync(join(OUT, `${t.key}.pdf`), pdf);
      await page.screenshot({ path: join(OUT, `${t.key}-media-print.png`), fullPage: true });
    } catch (e) {
      entry.issues.push({ kind: "gagal", severity: "fail", detail: String(e.message).split("\n")[0].slice(0, 200) });
    }
    await page.close();
    report.push(entry);
    console.log(`${entry.issues.some((i) => i.severity === "fail") ? "!!" : "ok"} ${t.key}: ${entry.pages ?? "?"} halaman, ${entry.bytes} byte, ${entry.issues.map((i) => i.kind).join(", ") || "tanpa isu"}`);
  }
} finally {
  await browser.close();
}

writeFileSync(join(OUT, "print-report.json"), JSON.stringify(report, null, 2));
const lines = ["# Laporan cetak (media print dan page.pdf)", "", "| Dokumen | Halaman PDF | Ukuran | Logo | Isu |", "| --- | --- | --- | --- | --- |"];
for (const r of report) lines.push(`| ${r.key} | ${r.pages ?? "-"} | ${r.bytes} B | ${r.logo ?? "-"} | ${r.issues.map((i) => `[${i.severity}] ${i.kind}: ${i.detail}`).join("; ") || "-"} |`);
lines.push("", "Pemeriksaan memakai gaya komputasi di media print, bukan piksel PDF. Cetak ke printer A5 dan thermal 58mm sungguhan: belum diverifikasi di perangkat.");
writeFileSync(join(OUT, "print-report.md"), lines.join("\n"));
const failed = report.some((r) => r.issues.some((i) => i.severity === "fail"));
process.exit(failed && !args["no-fail"] ? 1 : 0);
