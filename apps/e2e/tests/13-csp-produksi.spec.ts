/**
 * Alur 13: halaman utama tetap berfungsi di bawah header keamanan produksi (Content-Security-Policy dari
 * infra/caddy/Caddyfile). Server E2E (vite preview) tidak memakai Caddy, jadi CSP yang sama persis dibaca dari
 * Caddyfile lalu ditempelkan ke setiap respons dokumen. Pelanggaran CSP (event securitypolicyviolation atau pesan
 * konsol) menggagalkan tes: aplikasi staf (ECharts, MapLibre dengan worker blob:), Bantuan, Kesiapan Go-Live,
 * kuitansi & cetak voucher, halaman publik (/isolir, /cek-tagihan, /portal dengan CSP portal), dan service worker
 * aplikasi teknisi.
 *
 * Permintaan ke host selain server E2E (mis. tile OpenStreetMap) dibatalkan: tes tidak pernah menghubungi layanan luar.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { REPO_ROOT } from "../src/env";
import { clearRateLimits, loginUI, query } from "../src/support";

/** Ambil nilai Content-Security-Policy dari Caddyfile: blok umum (pertama) dan blok @portal (kedua). */
function cspFromCaddyfile(): { site: string; portal: string } {
  const text = readFileSync(resolve(REPO_ROOT, "infra/caddy/Caddyfile"), "utf8");
  const found = [...text.matchAll(/Content-Security-Policy "([^"]+)"/g)].map((m) => m[1]!.replace(/\{\$CSP_MAP_SOURCES\}/g, "").replace(/ {2,}/g, " "));
  expect(found.length, "Caddyfile harus memuat CSP umum dan CSP portal").toBeGreaterThanOrEqual(2);
  return { site: found[0]!, portal: found[1]! };
}

const CSP = cspFromCaddyfile();

/** Pasang CSP produksi pada dokumen dari server E2E dan catat semua pelanggaran. */
async function withProductionCsp(page: Page): Promise<string[]> {
  const violations: string[] = [];
  const webOrigin = new URL(test.info().project.use.baseURL!).origin;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.protocol === "blob:" || url.protocol === "data:") return route.continue();
    // Tidak ada panggilan ke dunia luar (tile peta, font, dsb.)
    if (url.origin !== webOrigin) return route.abort();
    if (req.resourceType() !== "document") return route.continue();
    const res = await route.fetch();
    const portal = url.pathname === "/portal" || url.pathname.startsWith("/portal/");
    await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy": portal ? CSP.portal : CSP.site } });
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      const list = ((window as unknown as { __cspViolations?: string[] }).__cspViolations ??= []);
      list.push(`${e.violatedDirective} ${e.blockedURI} (${e.sourceFile}:${e.lineNumber}:${e.columnNumber})`);
    });
  });
  page.on("console", (msg) => {
    if (/Content Security Policy/i.test(msg.text())) violations.push(msg.text());
  });
  page.on("pageerror", (err) => violations.push(`pageerror: ${err.message}`));
  return violations;
}

async function expectNoViolations(page: Page, violations: string[], where: string): Promise<void> {
  const inPage = await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []);
  expect([...violations, ...inPage], `pelanggaran CSP / galat di ${where}`).toEqual([]);
}

test("aplikasi staf di bawah CSP produksi: dashboard, peta, NOC, laporan, Bantuan, Kesiapan Go-Live, cetak", async ({ page }) => {
  const violations = await withProductionCsp(page);
  await loginUI(page, "owner");

  const [payment] = await query<{ id: string }>("select id from payments order by created_at desc limit 1");
  const [batch] = await query<{ id: string }>("select id from voucher_batches order by created_at desc limit 1");

  const pages: { path: string; ready: (p: Page) => Promise<void> }[] = [
    { path: "/", ready: (p) => expect(p.locator("canvas").first()).toBeVisible() },
    { path: "/map", ready: (p) => expect(p.locator(".maplibregl-canvas")).toBeVisible() },
    { path: "/noc", ready: (p) => expect(p.getByRole("heading", { level: 1 }).first()).toBeVisible() },
    { path: "/laporan", ready: (p) => expect(p.getByRole("heading", { level: 1 }).first()).toBeVisible() },
    { path: "/bantuan", ready: (p) => expect(p.getByRole("heading", { name: "Bantuan" }).first()).toBeVisible() },
    { path: "/go-live", ready: (p) => expect(p.getByRole("heading", { name: "Kesiapan Go-Live" }).first()).toBeVisible() },
    { path: "/impor-data", ready: (p) => expect(p.getByRole("heading", { name: "Impor Data" }).first()).toBeVisible() },
    { path: "/system", ready: (p) => expect(p.getByRole("heading", { level: 1 }).first()).toBeVisible() },
  ];
  if (payment) pages.push({ path: `/kuitansi/${payment.id}?layout=a5`, ready: (p) => expect(p.getByText(/kuitansi/i).first()).toBeVisible() });
  if (batch) pages.push({ path: `/voucher-hotspot/cetak?batchId=${batch.id}`, ready: (p) => expect(p.getByText("Kode voucher").first()).toBeVisible() });

  for (const { path, ready } of pages) {
    await page.goto(path);
    await ready(page);
    // Beri waktu worker blob:/chunk lazy dimuat sebelum memeriksa pelanggaran
    await page.waitForLoadState("networkidle");
    await expectNoViolations(page, violations, path);
  }
});

/**
 * Efek kaca (Liquid Glass) menggambar PNG data: ke filter SVG dan menyuntik satu <style>; CSP produksi harus
 * mengizinkannya tanpa pelanggaran pada ketiga pilihan "Efek kaca" (localStorage omvi.glass). Sebelum fitur kaca ada,
 * tes ini tetap lulus (nilai itu tidak dibaca) dan hanya membuktikan kerangka staf bersih di bawah CSP.
 */
for (const glass of ["penuh", "ringan", "mati"]) {
  test(`kerangka staf di bawah CSP produksi dengan efek kaca ${glass}`, async ({ page }) => {
    const violations = await withProductionCsp(page);
    await page.addInitScript((value) => localStorage.setItem("omvi.glass", value), glass);
    await loginUI(page, "owner");
    for (const path of ["/customers", "/kasir", "/settings"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, violations, `${path} (kaca ${glass})`);
    }
  });
}

test("halaman publik di bawah CSP produksi: /isolir, /cek-tagihan, /portal", async ({ page }) => {
  await clearRateLimits();
  const violations = await withProductionCsp(page);
  await page.goto("/cek-tagihan");
  await expect(page.getByLabel("ID pelanggan")).toBeVisible();
  await expectNoViolations(page, violations, "/cek-tagihan");

  await page.goto("/isolir");
  await expect(page).toHaveTitle(/.+/);
  await page.waitForLoadState("networkidle");
  await expectNoViolations(page, violations, "/isolir");

  await page.goto("/portal");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("body")).not.toBeEmpty();
  await expectNoViolations(page, violations, "/portal");
});

test("tab Akun teknisi: tombol Panduan membuka panduan Teknisi di Bantuan (CSP produksi)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const violations = await withProductionCsp(page);
  await loginUI(page, "teknisi", { path: "/teknisi" });
  await page.goto("/teknisi/akun");
  await page.getByRole("link", { name: "Panduan" }).click();
  await expect(page).toHaveURL(/\/bantuan\?p=teknisi/);
  await expect(page.getByRole("heading", { name: "Panduan Teknisi" }).first()).toBeVisible();
  await expectNoViolations(page, violations, "/bantuan?p=teknisi");
});

test.describe("service worker aplikasi teknisi", () => {
  test.use({ serviceWorkers: "allow", viewport: { width: 390, height: 844 } });

  test("terdaftar dan aktif di bawah CSP produksi", async ({ page }) => {
    const violations = await withProductionCsp(page);
    await loginUI(page, "teknisi", { path: "/teknisi" });
    await page.goto("/teknisi");
    const state = await page.evaluate(async () => {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 20_000))]);
      // "ready" sudah terpenuhi saat worker masih "activating"; tunggu sampai benar-benar aktif
      const deadline = Date.now() + 20_000;
      while (reg?.active && reg.active.state !== "activated" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      return reg?.active?.state ?? null;
    });
    expect(state).toBe("activated");
    await expectNoViolations(page, violations, "/teknisi");
    // Bersihkan supaya cache SW tidak terbawa ke spec lain
    await page.evaluate(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      for (const k of await caches.keys()) await caches.delete(k);
    });
  });
});
