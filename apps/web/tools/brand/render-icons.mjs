/**
 * Render favicon dan ikon PWA dari tanda logo PROTOTYPE (owner A4, 17 Dec 2026), memakai geometri yang sama
 * dengan komponen BrandLogo (src/components/brand/mark.ts) dan warna dari src/lib/palette.ts.
 *
 * Jalankan dari akar repo (Node 23.6+ untuk impor .ts langsung, Chromium Playwright sudah terpasang untuk e2e):
 *   node apps/web/tools/brand/render-icons.mjs
 * Menulis apps/web/public/favicon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png.
 * Hasilnya di-commit; jalankan ulang hanya bila tanda berubah. Tidak ada akses jaringan: SVG dimuat lewat
 * setContent ke halaman kosong dan di-screenshot.
 */
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { PALETTE } from "../../src/lib/palette.ts";
import { markColors, markSvg } from "../../src/components/brand/mark.ts";

const PUBLIC = new URL("../../public/", import.meta.url);
const colors = markColors(PALETTE);

// Playwright adalah devDependency @omvi/e2e; web tidak menambah dependensi baru.
const require = createRequire(fileURLToPath(new URL("../../../e2e/package.json", import.meta.url)));
const { chromium } = require("@playwright/test");

/** [berkas, ukuran px, opsi tanda]. Maskable/apple: ubin penuh tanpa sudut, isi di zona aman 80% (skala 0.72). */
const PNGS = [
  ["icon-192.png", 192, { rounded: true }],
  ["icon-512.png", 512, { rounded: true }],
  ["icon-maskable-512.png", 512, { rounded: false, scale: 0.72 }],
  ["apple-touch-icon.png", 180, { rounded: false, scale: 0.8 }],
];

writeFileSync(new URL("favicon.svg", PUBLIC), `${markSvg(colors)}\n`);
console.log("ditulis favicon.svg");

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [name, size, opts] of PNGS) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent">${markSvg(colors, { size, ...opts })}</body></html>`,
    );
    const png = await page.locator("svg").screenshot({ omitBackground: true, type: "png" });
    writeFileSync(new URL(name, PUBLIC), png);
    console.log("ditulis", name);
  }
} finally {
  await browser.close();
}
